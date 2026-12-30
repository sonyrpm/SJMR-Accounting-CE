/**
 * Fix 957 (General companies): the report "Tax kept back" and the certificate number that often arrives after the receipt was saved.
 * Saving a certificate changes no figure and no journal, so it is also allowed in a closed year (desktop/year-end-schema.mjs).
 */
import { asNum, asStr, appSql, withTx } from "@/lib/app-db";
import { authMiddleware } from "@/lib/auth/middleware";
import { LIVE_VOUCHER_SQL } from "@/lib/journal";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { money } from "@/lib/money";
import { requireModule, writeAudit } from "@/lib/staff";
import { activeRegime, generalTax } from "@/lib/tax/meta";
import { withholdingAccountsOf } from "@/lib/tax/packs/gen/profile";
import { checkCert, parseWhtCerts, parseWhtLines, type WhtSide } from "@/lib/withholding";
import type { WhtBalance, WhtReport, WhtReportRow } from "@/lib/withholding-report";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const withholdingReport = createServerFn({ method: "GET", name: "withholding.withholdingReport" })
  .middleware([authMiddleware])
  .validator((d: { from?: string; to?: string }) => ({ from: String(d?.from || ""), to: String(d?.to || "") }))
  .handler(async ({ data, context }): Promise<WhtReport> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    if (activeRegime() !== "GEN") throw new Error("This report is only for a General company.");
    if (!DAY.test(data.from) || !DAY.test(data.to)) throw new Error("Choose the From and To dates.");
    if (data.from > data.to) throw new Error("The From date is after the To date.");
    const rows: WhtReportRow[] = [];
    for (const kind of ["receipt", "payment"] as const) {
      const sale = kind === "receipt";
      const found = await sql.query<Record<string, unknown>>(
        sale
          ? `select r.id, r.receipt_date::text as d, r.receipt_no as no, p.name as party, coalesce(p.trn, '') as tax_no, r.amount, r.discount_amount, r.wht_lines, r.wht_certs,
               coalesce((select string_agg(i.invoice_no, ', ' order by i.invoice_date, i.invoice_no) from receipt_allocations a join invoices i on i.id = a.invoice_id where a.receipt_id = r.id), one.invoice_no, '') as documents
             from receipts r join customers p on p.id = r.customer_id left join invoices one on one.id = r.invoice_id
             where r.wht_amount > 0 and r.receipt_date between $1 and $2 and upper(coalesce(r.pdc_status, '')) not in ('BOUNCED', 'CANCELLED') order by r.receipt_date, r.created_at`
          : `select r.id, r.payment_date::text as d, r.payment_no as no, p.name as party, coalesce(p.trn, '') as tax_no, r.amount, r.discount_amount, r.wht_lines, r.wht_certs,
               coalesce((select string_agg(coalesce(nullif(i.supplier_inv_no, ''), i.purchase_no), ', ' order by i.purchase_date, i.purchase_no) from vendor_payment_allocations a join purchases i on i.id = a.purchase_id where a.payment_id = r.id), nullif(one.supplier_inv_no, ''), one.purchase_no, '') as documents
             from vendor_payments r join suppliers p on p.id = r.supplier_id left join purchases one on one.id = r.purchase_id
             where r.wht_amount > 0 and r.payment_date between $1 and $2 and upper(coalesce(r.pdc_status, '')) not in ('BOUNCED', 'CANCELLED') order by r.payment_date, r.created_at`,
        [data.from, data.to],
      );
      for (const r of found) {
        const certs = parseWhtCerts(r.wht_certs);
        for (const l of parseWhtLines(r.wht_lines)) {
          rows.push({
            kind, id: asStr(r.id), date: asStr(r.d).slice(0, 10), no: asStr(r.no), party: asStr(r.party), taxNo: asStr(r.tax_no), documents: asStr(r.documents),
            settled: money(asNum(r.amount) + asNum(r.discount_amount)), taxId: l.id, tax: l.name, pct: l.pct, code: l.code, amount: l.amount, cert: certs[l.id]?.no || "", certDate: certs[l.id]?.date || "",
          });
        }
      }
    }
    // what is still open on the accounts, whatever was claimed or paid by a journal
    const codes = new Map<string, WhtSide>();
    for (const a of withholdingAccountsOf(generalTax().withholding)) codes.set(a.code, a.side === "input" ? "sales" : "purchases");
    for (const r of rows) codes.set(r.code, r.kind === "receipt" ? "sales" : "purchases");
    const moved = codes.size
      ? await sql.query<{ code: string; name: string; n: number }>(
          `select a.code, a.name, coalesce(sum(case when v.id is not null then l.debit - l.credit end), 0)::float8 as n
             from accounts a left join voucher_lines l on l.account_id = a.id
             left join (select v.id from vouchers v where v.voucher_date <= $2 and ${LIVE_VOUCHER_SQL}) v on v.id = l.voucher_id
            where a.code = any($1::text[]) group by a.code, a.name order by a.code`,
          [[...codes.keys()], data.to],
        )
      : [];
    const balances: WhtBalance[] = moved.map((m) => ({ code: asStr(m.code), name: asStr(m.name), side: codes.get(asStr(m.code))!, balance: money(codes.get(asStr(m.code)) === "sales" ? asNum(m.n) : -asNum(m.n)) }));
    return { from: data.from, to: data.to, rows, balances };
  });

/** Writes the certificate number of one tax kept back. The receipt or payment, its journal and every balance stay as they are. */
export const saveWhtCertificate = createServerFn({ method: "POST", name: "withholding.saveWhtCertificate" })
  .middleware([authMiddleware])
  .validator((d: { kind?: string; id?: string; taxId?: string; no?: string; date?: string }) => ({ kind: d?.kind === "payment" ? ("payment" as const) : ("receipt" as const), id: String(d?.id || ""), taxId: String(d?.taxId || ""), no: d?.no, date: d?.date }))
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const sale = data.kind === "receipt";
    const staff = await requireModule(sql, context.userId, sale ? "receipts" : "vendorPayments", "edit");
    const cert = checkCert(data.no, data.date);
    if (!cert.ok) throw new Error(cert.error);
    const table = sale ? "receipts" : "vendor_payments";
    return withTx(sql, async () => {
      const [row] = await sql.query<Record<string, unknown>>(`select * from ${table} where id = $1 for update`, [data.id]);
      if (!row) throw new Error(sale ? "Receipt not found" : "Payment not found");
      const line = parseWhtLines(row.wht_lines).find((l) => l.id === data.taxId);
      if (!line) throw new Error("This tax is not kept back on that voucher any more. Run the report again.");
      const certs = parseWhtCerts(row.wht_certs);
      const old = certs[line.id];
      if (cert.value.no || cert.value.date) certs[line.id] = cert.value;
      else delete certs[line.id];
      await sql.query(`update ${table} set wht_certs = $1 where id = $2`, [Object.keys(certs).length ? JSON.stringify(certs) : null, data.id]);
      await writeAudit(sql, staff, {
        action: "TAX_KEPT_BACK_CERTIFICATE", entityType: sale ? "Receipt" : "VendorPayment", entityId: data.id, entityNo: asStr(sale ? row.receipt_no : row.payment_no), amount: line.amount,
        notes: `${line.name}: certificate ${old?.no || "none"} -> ${cert.value.no || "none"}. No figure changed.`,
      });
      return { ok: true as const, cert: cert.value.no, certDate: cert.value.date };
    });
  });
