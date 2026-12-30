import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { assertUaeBooks } from "@/lib/tax/uae-only";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { requireModule } from "@/lib/staff";
import { getSettings } from "./helpers";
import { ensurePlaces } from "@/lib/places-schema";
import { money } from "@/lib/money";
import { buildVat201, type Vat201Doc, type Vat201Report } from "@/lib/vat201";
import { supplierBillLabel } from "@/lib/supplier-bill";

export const vat201Report = createServerFn({ method: "GET", name: "vat201.vat201Report" })
  .middleware([authMiddleware])
  .validator((d: { from: string; to: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "reports", "view");
    assertUaeBooks("The VAT 201 report");
    const settings = await getSettings(sql);
    const trn = String(settings.vat_trn || "").trim();
    await ensurePlaces(sql);
    const from = String(data.from || "");
    const to = String(data.to || "");
    if (!from || !to || from > to) throw new Error("Choose a valid date range");
    const sales = await sql.query<Record<string, unknown>>(
      `select i.id, i.invoice_no as no, i.invoice_date as date, i.subtotal, i.discount, i.vat_amount,
              coalesce(i.vat_kind, '') as vat_kind, i.place_of_supply_name, i.place_of_supply_id,
              c.name as party, i.customer_id as party_id
       from invoices i join customers c on c.id = i.customer_id
       where i.invoice_date between $1 and $2 and i.status <> 'CANCELLED'`,
      [from, to],
    );
    const credits = await sql.query<Record<string, unknown>>(
      `select cn.id, cn.credit_note_no as no, cn.credit_date as date, cn.amount, cn.vat_amount,
              cn.place_of_supply_name, cn.place_of_supply_id, c.name as party, coalesce(li.vat_kind, '') as linked_kind
       from credit_notes cn join customers c on c.id = cn.customer_id
       left join invoices li on li.id = cn.invoice_id
       where cn.credit_date between $1 and $2`,
      [from, to],
    );
    const purchases = await sql.query<Record<string, unknown>>(
      `select p.id, p.supplier_inv_no as no, p.purchase_date as date, p.subtotal, p.discount, p.vat_amount,
              coalesce(p.vat_kind, '') as vat_kind, s.name as party, p.supplier_id as party_id
       from purchases p join suppliers s on s.id = p.supplier_id
       where p.purchase_date between $1 and $2 and p.status <> 'CANCELLED'`,
      [from, to],
    );
    let debits: Record<string, unknown>[];
    try {
      debits = await sql.query<Record<string, unknown>>(
        `select dn.id, dn.debit_note_no as no, dn.debit_date as date, dn.amount, dn.vat_amount,
                dn.place_of_supply_name, coalesce(dn.rc_vat_amount, 0) as rc_vat, s.name as party
         from debit_notes dn join suppliers s on s.id = dn.supplier_id
         where dn.debit_date between $1 and $2`,
        [from, to],
      );
    } catch {
      debits = [];
    }
    // Fix 405: the tax treatment chosen on each party (old books without the column: none chosen).
    // The column is looked up first: a failed query would end a surrounding transaction (VAT return submission).
    const treatmentsOf = async (table: "customers" | "suppliers") => {
      const has = await sql.query<Record<string, unknown>>(
        "select 1 from information_schema.columns where table_schema = current_schema() and table_name = $1 and column_name = 'tax_treatment'",
        [table],
      );
      if (!has.length) return new Map<string, string>();
      const rows = await sql.query<{ id: string; tax_treatment: string | null }>(`select id, tax_treatment from ${table} where coalesce(tax_treatment, '') <> ''`);
      return new Map(rows.map((r) => [asStr(r.id), asStr(r.tax_treatment)]));
    };
    const custTreatment = await treatmentsOf("customers");
    const suppTreatment = await treatmentsOf("suppliers");
    const places = await sql.query<{ id: string; code: string }>("select id, code from places_of_supply");
    const codeById = new Map(places.map((row) => [asStr(row.id), asStr(row.code)]));
    const docs: Vat201Doc[] = [
      ...sales.map((row) => ({
        id: asStr(row.id),
        docNo: asStr(row.no),
        date: asStr(row.date).slice(0, 10),
        party: asStr(row.party),
        kind: "invoice" as const,
        vatKind: asStr(row.vat_kind),
        taxable: money(asNum(row.subtotal) - asNum(row.discount)),
        vat: asNum(row.vat_amount),
        placeName: row.place_of_supply_name ? asStr(row.place_of_supply_name) : "",
        placeCode: codeById.get(asStr(row.place_of_supply_id)) || "",
        partyTreatment: custTreatment.get(asStr(row.party_id)) || "",
      })),
      ...credits.map((row) => ({
        id: asStr(row.id),
        docNo: asStr(row.no),
        date: asStr(row.date).slice(0, 10),
        party: asStr(row.party),
        kind: "credit-note" as const,
        // Fix 114: a note without VAT takes its category (zero-rated, exempt ...) from the invoice it credits
        vatKind: asStr(row.linked_kind),
        taxable: money(asNum(row.amount) - asNum(row.vat_amount)),
        vat: asNum(row.vat_amount),
        placeName: row.place_of_supply_name ? asStr(row.place_of_supply_name) : "",
        placeCode: codeById.get(asStr(row.place_of_supply_id)) || "",
      })),
      ...purchases.map((row) => ({
        id: asStr(row.id),
        docNo: supplierBillLabel(row.no),
        date: asStr(row.date).slice(0, 10),
        party: asStr(row.party),
        kind: "purchase" as const,
        vatKind: asStr(row.vat_kind),
        taxable: money(asNum(row.subtotal) - asNum(row.discount)),
        vat: asNum(row.vat_amount),
        placeName: "",
        placeCode: "",
        partyTreatment: suppTreatment.get(asStr(row.party_id)) || "",
      })),
      ...debits.map((row) => ({
        id: asStr(row.id),
        docNo: asStr(row.no),
        date: asStr(row.date).slice(0, 10),
        party: asStr(row.party),
        kind: "debit-note" as const,
        // a debit note that took back reverse-charge VAT (Settings switch) reduces boxes 3 and 10 like the bill did
        vatKind: asNum(row.rc_vat) > 0 ? "REVERSE" : "",
        taxable: money(asNum(row.amount) - asNum(row.vat_amount)),
        vat: asNum(row.rc_vat) > 0 ? asNum(row.rc_vat) : asNum(row.vat_amount),
        placeName: "",
        placeCode: "",
      })),
    ];
    const report: Vat201Report = buildVat201(docs);
    return {
      from,
      to,
      company: {
        company_name: settings.company_name,
        address: settings.address,
        vat_trn: trn,
        currency: "AED",
      },
      rangeLabel: "Custom range for internal review. This is not an FTA filing." + (!trn ? " Tax registration number is not set. Add it in Company settings before filing a return." : ""),
      ...report,
    };
  });
