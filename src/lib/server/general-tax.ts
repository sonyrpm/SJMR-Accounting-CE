/**
 * Fix 639: Settings > Tax "General tax setup" of a General company (any country): read and save its own tax setup.
 * Writes go through general-tax-setup.ts (saved documents are never changed). Only a General company has this card.
 */
import { money, moneyHalfUnit } from "@/lib/money";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, withTx } from "@/lib/app-db";
import { requireActiveStaff, requireModule, writeAudit } from "@/lib/staff";
import { readGeneralSetup, writeGeneralSetup } from "@/lib/general-tax-setup";
import { checkGeneralTax, GEN_PART_ACCOUNTS, partAccountsOf, type GeneralTax } from "@/lib/tax/packs/gen/profile";
import { buildGeneralTaxReport, reconcileTax, type GeneralTaxReport, type GenLine, type GenPosted, type GenRegisterRow } from "@/lib/general-tax-report";
import { LIVE_VOUCHER_SQL } from "@/lib/journal";
import { setGeneralTax } from "@/lib/tax/meta";
import { taxCodeOf, type TaxCodeFields } from "@/lib/tax-code";
import { checkRateList, extraRatesProblem, sameSetup } from "@/lib/general-tax-form";
import { ensureTaxRates } from "@/lib/tax-schema";
import { savedExtrasOf } from "@/lib/general-extras";
import { generalPrintProblems, parseGeneralPrint, type GeneralPrintProfile } from "@/lib/general-print-profile";

/** Fix 649: `draft` = a setup being prepared (JSON text as typed, not active); "" when none. Fix 954: `rates` = the company's rate list. */
export type GeneralTaxState = { general: boolean; value: GeneralTax; documents: number; draft: string; rates: GeneralRateRow[] };
export type GeneralRateRow = { id: string; name: string; rate: number; isDefault: boolean; isActive: boolean } & TaxCodeFields;

async function readRates(sql: Awaited<ReturnType<typeof appSql>>): Promise<GeneralRateRow[]> {
  await ensureTaxRates(sql);
  const rows = await sql.query<Record<string, unknown>>("select * from tax_rates order by is_default desc, rate desc, name");
  return rows.map((r) => ({ id: String(r.id), name: String(r.name ?? ""), rate: Number(r.rate) || 0, isDefault: r.is_default === true, isActive: r.is_active !== false, ...taxCodeOf(r) }));
}

async function stateOf(sql: Awaited<ReturnType<typeof appSql>>): Promise<GeneralTaxState> {
  const now = await readGeneralSetup(sql);
  if (now.regime !== "GEN") return { general: false, value: now.value, documents: 0, draft: "", rates: [] };
  return { general: true, value: now.value, documents: await documentCount(sql), draft: await readDraft(sql), rates: await readRates(sql) };
}

async function readDraft(sql: Awaited<ReturnType<typeof appSql>>): Promise<string> {
  const rows = await sql.query<{ d: string | null }>("select to_jsonb(s) ->> 'general_tax_draft' as d from settings s where id = 'company'").catch(() => []);
  return String(rows[0]?.d || "");
}

async function documentCount(sql: Awaited<ReturnType<typeof appSql>>): Promise<number> {
  let n = 0;
  for (const table of ["invoices", "purchases", "credit_notes", "debit_notes"]) {
    const rows = await sql.query<{ n: number }>(`select count(*)::int as n from ${table}`).catch(() => [{ n: 0 }]);
    n += Number(rows[0]?.n || 0);
  }
  return n;
}

export const getGeneralTax = createServerFn({ method: "GET", name: "general-tax.getGeneralTax" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<GeneralTaxState> => {
    const sql = await appSql();
    await requireActiveStaff(sql, context.userId);
    return stateOf(sql);
  });

export const saveGeneralTax = createServerFn({ method: "POST", name: "general-tax.saveGeneralTax" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d)
  .handler(async ({ data, context }): Promise<GeneralTaxState> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "taxSettings", "edit");
    const before = await readGeneralSetup(sql);
    if (before.regime !== "GEN") throw new Error("This is not a General company.");
    const old = await readRates(sql);
    // Fix 954: the setup screen sends the whole rate list with it; without a list only the setup is written (as before)
    const list = data?.taxOn === true && data.rateList != null ? checkRateList(data.rateList, new Set(old.map((r) => r.id))) : null;
    if (list && !list.ok) throw new Error(list.error);
    const input = list ? { ...data, defaultRatePct: list.value.find((r) => r.usual)?.rate, rates: [] } : data || {};
    const checked = checkGeneralTax(input);
    if (!checked.ok) throw new Error(checked.error);
    const wrongRate = extraRatesProblem(checked.value.extras, list ? list.value : old.map((r) => ({ code: r.code, rate: r.rate, active: r.isActive }))); // Fix 956
    if (wrongRate) throw new Error(wrongRate);
    // the rate list alone may be changed by whoever may edit the tax settings, the setup itself only by an administrator
    if (staff.role !== "ADMIN" && staff.role !== "SUPERADMIN" && !(list && sameSetup(before.value, checked.value))) throw new Error("Only an administrator can change the tax setup.");
    const removed = Array.isArray(data?.removedRates) ? data.removedRates.map(String) : [];
    const saved = await withTx(sql, async () => {
      const value = await writeGeneralSetup(sql, checked.value, { creating: false, ...(list ? { rates: { list: list.value, removed } } : {}) });
      const heldText = value.withholding.length ? ` Tax kept back: ${value.withholding.map((w) => `${w.name} ${w.pct}%`).join(", ")}.` : before.value.withholding.length ? " Tax kept back: none." : ""; // Fix 957
      const words = value.taxOn ? `${value.taxName} on, usual rate ${value.defaultRatePct}%, tax number called "${value.taxIdLabel}"` : "tax off";
      const was = before.value.taxOn ? `${before.value.taxName} on, usual rate ${before.value.defaultRatePct}%` : "tax off";
      const more = [value.parts.length ? `${value.parts.length} parts` : "", value.extras.length ? `extra taxes ${value.extras.map((x) => x.name).join(", ")}` : "", value.inputRecovery !== "yes" ? `input recovery ${value.inputRecovery}${value.inputRecovery === "partial" ? ` ${value.recoverPct}%` : ""}` : ""].filter(Boolean).join("; ");
      await writeAudit(sql, staff, { action: "GENERAL_TAX_SETUP", entityType: "Settings", entityId: "company", notes: `Tax setup activated: ${was} -> ${words}${more ? `; ${more}` : ""}.${list ? ` Rates: ${list.value.filter((r) => r.active).map((r) => `${r.name} ${r.rate}%`).join(", ")}.` : ""}${heldText}` });
      // Fix 649: activating ends the draft (same transaction)
      await sql.query("update settings set general_tax_draft = null where id = 'company'").catch(() => undefined);
      return value;
    });
    setGeneralTax(saved);
    return stateOf(sql);
  });

/**
 * Fix 651: saves the General print profile (Invoice Design card): date format, registration number, legal note, currency code beside
 * the total. Administrator only; printed documents change, saved figures do not.
 */
export const saveGeneralPrint = createServerFn({ method: "POST", name: "general-tax.saveGeneralPrint" })
  .middleware([authMiddleware])
  .validator((d: Record<string, unknown>) => d || {})
  .handler(async ({ data, context }): Promise<GeneralPrintProfile> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "taxSettings", "edit");
    if (staff.role !== "ADMIN" && staff.role !== "SUPERADMIN") throw new Error("Only an administrator can change the print profile.");
    const now = await readGeneralSetup(sql);
    if (now.regime !== "GEN") throw new Error("This is not a General company.");
    const problems = generalPrintProblems(data || {});
    if (problems.length) throw new Error(problems[0]);
    const value = parseGeneralPrint(data || {});
    await withTx(sql, async () => {
      await sql.query("update settings set general_print = $1 where id = 'company'", [JSON.stringify(value)]);
      await writeAudit(sql, staff, { action: "GENERAL_PRINT_PROFILE", entityType: "Settings", entityId: "company", notes: `Print profile: date ${value.dateFormat}${value.regNo ? `, ${value.regLabel} ${value.regNo}` : ""}${value.legalNote ? ", legal note" : ""}${value.isoOnTotal ? ", currency code on the total" : ""}.` });
    });
    return value;
  });

/** Fix 649: keeps a setup being prepared without checking it (an incomplete draft is allowed). Nothing changes for documents. */
export const saveGeneralTaxDraft = createServerFn({ method: "POST", name: "general-tax.saveGeneralTaxDraft" })
  .middleware([authMiddleware])
  .validator((d: { draft?: unknown }) => d || {})
  .handler(async ({ data, context }): Promise<{ ok: true; draft: string }> => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "taxSettings", "edit");
    if (staff.role !== "ADMIN" && staff.role !== "SUPERADMIN") throw new Error("Only an administrator can change the tax setup.");
    const now = await readGeneralSetup(sql);
    if (now.regime !== "GEN") throw new Error("This is not a General company.");
    const text = data.draft == null ? "" : String(data.draft);
    if (text.length > 30000) throw new Error("The draft is too long.");
    if (text) {
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("x");
      } catch {
        throw new Error("The draft could not be read.");
      }
    }
    await sql.query("alter table settings add column if not exists general_tax_draft text").catch(() => undefined);
    await withTx(sql, async () => {
      await sql.query("update settings set general_tax_draft = $1 where id = 'company'", [text || null]);
      await writeAudit(sql, staff, { action: text ? "GENERAL_TAX_DRAFT" : "GENERAL_TAX_DRAFT_DISCARDED", entityType: "Settings", entityId: "company", notes: text ? "Tax setup draft saved (not active)." : "Tax setup draft discarded." });
    });
    return { ok: true, draft: text };
  });

const extrasOf = (raw: unknown) => savedExtrasOf(raw).map((x) => ({ name: x.name, base: x.base, amount: x.amount, ...(x.kind ? { fixed: true } : {}), ...(x.lines ? { lines: x.lines } : {}) }));

/** Fix 654: today's extra taxes, then every other one the documents posted (by name and accounts), in the order first seen. */
async function postedExtras(sql: { query<T = Record<string, unknown>>(t: string, p?: unknown[]): Promise<T[]> }, current: Array<{ name: string; output: string; input: string }>) {
  const out = current.map((x) => ({ name: x.name, output: x.output, input: x.input }));
  const seen = new Set(out.map((x) => `${x.output}|${x.input}`));
  for (const table of ["invoices", "purchases"]) {
    const rows = await sql.query<{ g: string | null }>(`select to_jsonb(d)->>'gen_extra_tax' as g from ${table} d where coalesce(to_jsonb(d)->>'gen_extra_tax', '') not in ('', '[]')`);
    for (const r of rows) {
      for (const x of savedExtrasOf(r.g)) {
        const key = `${x.output}|${x.input}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ name: x.name, output: x.output, input: x.input });
      }
    }
  }
  return out;
}

/**
 * Fix 641: the tax report of a General company: summary by rate, credit / debit notes, reverse charge, not recoverable, net payable,
 * the split by part (live journal lines on the part accounts) and the sales and purchase registers. Read only.
 */
export const generalTaxReport = createServerFn({ method: "GET", name: "general-tax.generalTaxReport" })
  .middleware([authMiddleware])
  .validator((d: { from?: string; to?: string }) => d || {})
  .handler(async ({ data, context }): Promise<GeneralTaxReport> => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    const day = /^\d{4}-\d{2}-\d{2}$/;
    const from = day.test(String(data.from || "")) ? String(data.from) : "1900-01-01";
    const to = day.test(String(data.to || "")) ? String(data.to) : "2999-12-31";
    if (from > to) throw new Error("The From date is after the To date.");
    return (await loadGeneralTaxReport(sql, from, to)).report;
  });

/** Fix 958: the journals of a sent return, its payment or its adjustment: they move the tax on, they are no tax of a period. */
export const NOT_A_RETURN_SQL = "coalesce(v.source_type, '') not in ('TaxReturnSettlement', 'TaxReturnPayment', 'TaxReturnAdjustment')";

export type GeneralTaxData = { report: GeneralTaxReport; setup: GeneralTax; saleLines: GenLine[]; purchaseLines: GenLine[]; outCodes: string[]; inCodes: string[] };

/** The report with what it was made from (the tax return, Fix 958, works out its boxes from the same rows). The caller checks the right. */
export async function loadGeneralTaxReport(sql: Awaited<ReturnType<typeof appSql>>, from: string, to: string): Promise<GeneralTaxData> {
  const now = await readGeneralSetup(sql);
  if (now.regime !== "GEN") throw new Error("The tax report of a General company is only for a General company.");
  const num = (v: unknown) => Number(v || 0) || 0;
  const sales: GenRegisterRow[] = [];
  const inv = await sql.query<Record<string, unknown>>(
    `select i.id, i.invoice_date::text as d, i.invoice_no as no, c.name as party, coalesce(c.trn, '') as tax_no, i.subtotal, i.discount, i.vat_amount, i.total_amount, upper(coalesce(i.vat_kind, '')) as kind, to_jsonb(i)->>'gen_extra_tax' as extras
       from invoices i join customers c on c.id = i.customer_id
      where i.invoice_date between $1 and $2 and upper(coalesce(i.status, '')) not in ('CANCELLED', 'VOID', 'REVERSED', 'DRAFT') order by i.invoice_date, i.created_at`,
    [from, to],
  );
  for (const r of inv) sales.push({ kind: "invoice", id: String(r.id), date: String(r.d), no: String(r.no), party: String(r.party || ""), taxNo: String(r.tax_no || ""), taxable: num(r.subtotal) - num(r.discount), tax: num(r.vat_amount), total: num(r.total_amount), vatKind: String(r.kind || ""), recoverable: true, extras: extrasOf(r.extras) });
  const cn = await sql.query<Record<string, unknown>>(
    `select n.id, n.credit_date::text as d, n.credit_note_no as no, c.name as party, coalesce(c.trn, '') as tax_no, n.amount, n.vat_amount, n.invoice_id as link
       from credit_notes n join customers c on c.id = n.customer_id
      where n.credit_date between $1 and $2 and upper(coalesce(to_jsonb(n)->>'status', '')) not in ('CANCELLED', 'VOID', 'REVERSED', 'DRAFT') order by n.credit_date, n.created_at`,
    [from, to],
  );
  for (const r of cn) sales.push({ kind: "credit-note", id: String(r.id), date: String(r.d), no: String(r.no), party: String(r.party || ""), taxNo: String(r.tax_no || ""), taxable: num(r.amount) - num(r.vat_amount), tax: num(r.vat_amount), total: num(r.amount), vatKind: "", recoverable: true, linkId: r.link ? String(r.link) : undefined });
  const purchases: GenRegisterRow[] = [];
  const bills = await sql.query<Record<string, unknown>>(
    `select p.id, p.purchase_date::text as d, coalesce(nullif(p.supplier_inv_no, ''), p.purchase_no) as no, s.name as party, coalesce(s.trn, '') as tax_no, p.subtotal, p.discount, p.vat_amount, p.total_amount,
            upper(coalesce(p.vat_kind, '')) as kind, coalesce((to_jsonb(p)->>'itc_blocked')::boolean, false) as blocked, (to_jsonb(p)->>'itc_recover_pct')::float8 as pct, to_jsonb(p)->>'gen_extra_tax' as extras
       from purchases p join suppliers s on s.id = p.supplier_id
      where p.purchase_date between $1 and $2 and upper(coalesce(p.status, '')) not in ('CANCELLED', 'VOID', 'REVERSED', 'DRAFT') order by p.purchase_date, p.created_at`,
    [from, to],
  );
  // Fix 645: a bill of which only part of the tax was recovered carries the part that was not (same rounding as its journal)
  const notRecoveredOf = (tax: number, pct: unknown) => (pct == null ? 0 : money(tax - money((tax * Number(pct)) / 100)));
  for (const r of bills) purchases.push({ kind: "purchase", id: String(r.id), date: String(r.d), no: String(r.no), party: String(r.party || ""), taxNo: String(r.tax_no || ""), taxable: num(r.subtotal) - num(r.discount), tax: num(r.vat_amount), total: num(r.total_amount), vatKind: String(r.kind || ""), recoverable: r.blocked !== true, notRecovered: notRecoveredOf(num(r.vat_amount), r.pct), extras: extrasOf(r.extras) });
  const dn = await sql.query<Record<string, unknown>>(
    `select n.id, n.debit_date::text as d, n.debit_note_no as no, s.name as party, coalesce(s.trn, '') as tax_no, n.amount, n.vat_amount,
            coalesce((to_jsonb(p)->>'itc_blocked')::boolean, false) as blocked, (to_jsonb(p)->>'itc_recover_pct')::float8 as pct, n.purchase_id as link, upper(coalesce(p.vat_kind, '')) as bill_kind,
            (to_jsonb(n)->>'rc_vat_amount')::float8 as rc, (to_jsonb(n)->>'rc_recovered_amount')::float8 as rcr
       from debit_notes n join suppliers s on s.id = n.supplier_id left join purchases p on p.id = n.purchase_id
      where n.debit_date between $1 and $2 and upper(coalesce(to_jsonb(n)->>'status', '')) not in ('CANCELLED', 'VOID', 'REVERSED', 'DRAFT') order by n.debit_date, n.created_at`,
    [from, to],
  );
  for (const r of dn) {
    const base = { kind: "debit-note" as const, id: String(r.id), date: String(r.d), no: String(r.no), party: String(r.party || ""), taxNo: String(r.tax_no || ""), total: num(r.amount), linkId: r.link ? String(r.link) : undefined };
    // Fix 654: a return on a reverse-charge bill takes back its share of the pair (output, and the recovered part as input)
    const rc = num(r.rc);
    if (rc > 0 && String(r.bill_kind) === "REVERSE") {
      purchases.push({ ...base, taxable: num(r.amount) - num(r.vat_amount), tax: rc, vatKind: "REVERSE", recoverable: true, notRecovered: r.rcr == null ? 0 : money(rc - num(r.rcr)) });
      continue;
    }
    purchases.push({ ...base, taxable: num(r.amount) - num(r.vat_amount), tax: num(r.vat_amount), vatKind: "", recoverable: r.blocked !== true, notRecovered: notRecoveredOf(num(r.vat_amount), r.pct) });
  }
  const lines = async (table: string, fk: string, head: string, ids: string[]): Promise<GenLine[]> => {
    if (!ids.length) return [];
    const rows = await sql.query<Record<string, unknown>>(
      `select l.${fk} as doc, coalesce((to_jsonb(l)->>'tax_rate_value')::float8, (to_jsonb(h)->>'vat_rate_pct')::float8, 0) as rate, l.amount, l.vat_amount,
              upper(coalesce(to_jsonb(h)->>'vat_kind', '')) as kind, to_jsonb(t) as code_row
         from ${table} l join ${head} h on h.id = l.${fk}
         left join tax_rates t on t.id = coalesce(nullif(to_jsonb(l)->>'tax_rate_id', ''), nullif(to_jsonb(h)->>'tax_rate_id', ''))
        where l.${fk} = any($1::text[]) order by l.${fk}, l.sort_order, l.id`,
      [ids],
    );
    // Fix 646: each line's tax code and category (the line's code, else the document's; none = by rate and the document's kind)
    return rows.map((r) => {
      const ratePct = num(r.rate);
      const row = r.code_row && typeof r.code_row === "object" ? (r.code_row as Record<string, unknown>) : null;
      const fields = row ? taxCodeOf(row) : null;
      const category = fields ? fields.category : ratePct > 0 ? "standard" : String(r.kind) === "EXEMPT" ? "exempt" : "zero";
      return { docId: String(r.doc), ratePct, amount: num(r.amount), tax: num(r.vat_amount), category, code: fields?.code || "", authority: fields?.authority || "" };
    });
  };
  // Fix 654: the lines of the documents a note belongs to are read too (also when that document is in an earlier period)
  const withLinks = (rows: GenRegisterRow[], kind: string) => [...new Set(rows.flatMap((d) => (d.kind === kind ? [d.id] : d.linkId ? [d.linkId] : [])))];
  const saleLines = await lines("invoice_items", "invoice_id", "invoices", withLinks(sales, "invoice"));
  const purchaseLines = await lines("purchase_items", "purchase_id", "purchases", withLinks(purchases, "purchase"));
  // Fix 644: the split by part is read from every part account in the ledger, whatever the setup says today; a part removed later
  // keeps its history (named by today's setup, else by its account name). One tax without movement on the extra accounts = no split.
  const parts: { name: string; output: number; input: number }[] = [];
  // Fix 647 / 648: the parts' chosen accounts and the extra taxes' accounts are read too
  const partCodes = now.value.parts.length >= 2 ? partAccountsOf(now.value) : [];
  // Fix 654: the extra taxes are read from what the documents posted, so one removed from the setup keeps its history
  const extraTaxes = await postedExtras(sql, now.value.extras);
  const allCodes = [...new Set([...GEN_PART_ACCOUNTS.flatMap((c) => [c.output, c.input]), ...partCodes.flatMap((c) => [c.output, c.input]), ...extraTaxes.flatMap((x) => [x.output, x.input])])];
  const moved = await sql.query<{ code: string; name: string; dr: number; cr: number }>(
    `select a.code, max(a.name) as name, coalesce(sum(l.debit), 0)::float8 as dr, coalesce(sum(l.credit), 0)::float8 as cr
       from voucher_lines l join accounts a on a.id = l.account_id join vouchers v on v.id = l.voucher_id
      where a.code = any($1::text[]) and v.voucher_date between $2 and $3 and ${LIVE_VOUCHER_SQL} and ${NOT_A_RETURN_SQL}
      group by a.code`,
    [allCodes, from, to],
  );
  const at = (code: string) => moved.find((m) => m.code === code);
  const extraMoved = GEN_PART_ACCOUNTS.slice(1).some((c) => at(c.output) || at(c.input));
  if (now.value.parts.length >= 2 || extraMoved) {
    GEN_PART_ACCOUNTS.forEach((fallback, i) => {
      const codes = partCodes[i] || fallback;
      const o = at(codes.output);
      const n = at(codes.input);
      const current = now.value.parts[i]?.name;
      if (!current && !o && !n) return;
      const fromAccount = String(o?.name || n?.name || "").replace(/^(Output|Input)\s+/i, "").replace(/\s*\(recoverable\)\s*$/i, "").trim();
      parts.push({ name: current || fromAccount || `Part ${i + 1}`, output: num(o?.cr) - num(o?.dr), input: num(n?.dr) - num(n?.cr) });
    });
  }
  // Fix 647: each extra tax as its own row (its own accounts); with no parts the usual tax gets a row of its own first
  if (!parts.length && extraTaxes.some((x) => at(x.output) || at(x.input))) {
    const o = at(GEN_PART_ACCOUNTS[0].output);
    const n = at(GEN_PART_ACCOUNTS[0].input);
    parts.push({ name: now.value.taxName, output: num(o?.cr) - num(o?.dr), input: num(n?.dr) - num(n?.cr) });
  }
  for (const x of extraTaxes) {
    const o = at(x.output);
    const n = at(x.input);
    if (o || n) parts.push({ name: x.name, output: num(o?.cr) - num(o?.dr), input: num(n?.dr) - num(n?.cr) });
  }
  // Fix 652: the report against the ledger: every output / input tax account (usual tax, parts, extra taxes) in live journals of
  // the dates, and each document's own journals against the tax it should have posted
  const outCodes = [...new Set([...GEN_PART_ACCOUNTS.map((c) => c.output), ...partCodes.map((c) => c.output), ...extraTaxes.map((x) => x.output)])];
  const inCodes = [...new Set([...GEN_PART_ACCOUNTS.map((c) => c.input), ...partCodes.map((c) => c.input), ...extraTaxes.map((x) => x.input)])];
  const ledger = await sql.query<{ side: string; dr: number; cr: number }>(
    `select case when a.code = any($1::text[]) then 'out' else 'in' end as side, coalesce(sum(l.debit), 0)::float8 as dr, coalesce(sum(l.credit), 0)::float8 as cr
       from voucher_lines l join accounts a on a.id = l.account_id join vouchers v on v.id = l.voucher_id
      where (a.code = any($1::text[]) or a.code = any($2::text[])) and v.voucher_date between $3 and $4 and ${LIVE_VOUCHER_SQL} and ${NOT_A_RETURN_SQL}
      group by 1`,
    [outCodes, inCodes, from, to],
  );
  const led = (side: string) => ledger.find((r) => r.side === side);
  const docIds = [...sales, ...purchases].map((d) => d.id);
  const postedRows = docIds.length
    ? await sql.query<{ id: string; out_dr: number; out_cr: number; in_dr: number; in_cr: number }>(
        `select v.source_id as id,
                coalesce(sum(case when a.code = any($1::text[]) then l.debit end), 0)::float8 as out_dr, coalesce(sum(case when a.code = any($1::text[]) then l.credit end), 0)::float8 as out_cr,
                coalesce(sum(case when a.code = any($2::text[]) then l.debit end), 0)::float8 as in_dr, coalesce(sum(case when a.code = any($2::text[]) then l.credit end), 0)::float8 as in_cr
           from voucher_lines l join accounts a on a.id = l.account_id join vouchers v on v.id = l.voucher_id
          where v.source_id = any($3::text[]) and v.source_type in ('Invoice', 'CreditNote', 'Purchase', 'DebitNote') and ${LIVE_VOUCHER_SQL}
          group by v.source_id`,
        [outCodes, inCodes, docIds],
      )
    : [];
  const posted: GenPosted[] = postedRows.map((r) => ({ id: String(r.id), output: num(r.out_cr) - num(r.out_dr), input: num(r.in_dr) - num(r.in_cr) }));
  const report = buildGeneralTaxReport({ taxName: now.value.taxName, from, to, sales, purchases, saleLines, purchaseLines, parts });
  report.reconcile = reconcileTax({
    docs: [...sales, ...purchases],
    posted,
    ledgerOutput: num(led("out")?.cr) - num(led("out")?.dr),
    ledgerInput: num(led("in")?.dr) - num(led("in")?.cr),
    reportOutput: report.totals.netOutput,
    reportInput: report.totals.netInput,
    halfUnit: moneyHalfUnit(),
  });
  return { report, setup: now.value, saleLines, purchaseLines, outCodes, inCodes };
}
