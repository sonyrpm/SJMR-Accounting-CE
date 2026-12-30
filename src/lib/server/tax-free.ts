/** Fix 956 (General companies): tax-free customers on the main PC. Other companies: nothing is read or written. */
import type { Sql } from "@/lib/db";
import { asDate, asNum, asStr } from "@/lib/app-db";
import { activeRegime, generalTax, noTaxCompany, taxNameOf } from "@/lib/tax/meta";
import { taxCodeOf } from "@/lib/tax-code";
import { exemptRateOf, taxFreeNote, taxFreeOn, type TaxFreeFields } from "@/lib/tax-free";

async function fieldsOf(sql: Sql, customerId: string): Promise<TaxFreeFields | null> {
  const row = (await sql.query<{ c: Record<string, unknown> }>("select to_jsonb(c) as c from customers c where id = $1", [customerId]))[0]?.c;
  return row ? { tax_free: row.tax_free === true, tax_free_cert: asStr(row.tax_free_cert), tax_free_until: row.tax_free_until ? asDate(row.tax_free_until).slice(0, 10) : "" } : null;
}

/** The customer pays no tax on this date: the rate the document uses ("" = the company has none) and the text to keep; else null. */
export async function taxFreeCustomer(sql: Sql, customerId: string, date: string): Promise<{ rateId: string; note: string } | null> {
  if (activeRegime() !== "GEN" || noTaxCompany() || !generalTax().taxOn || !customerId) return null;
  const customer = await fieldsOf(sql, customerId);
  if (!customer || !taxFreeOn(customer, date)) return null;
  const rates = (await sql.query<Record<string, unknown>>("select * from tax_rates where rate = 0 order by name")).map((r) => ({ id: asStr(r.id), name: asStr(r.name), rate: asNum(r.rate), isActive: r.is_active !== false, ...taxCodeOf(r) }));
  return { rateId: exemptRateOf(rates, date)?.id || "", note: taxFreeNote(customer, taxNameOf()) };
}

/**
 * The rate of an invoice made from a repeating plan: a tax-free customer gets the exempt rate; one whose certificate has ended gets the
 * usual rate again instead of the exempt rate the plan was made with.
 */
export async function repeatTaxChoice(sql: Sql, customerId: string, date: string, plan: { taxRateId: string; vatKind: string }): Promise<{ taxRateId: string; vatKind: string }> {
  const free = await taxFreeCustomer(sql, customerId, date);
  if (free) return free.rateId ? { taxRateId: free.rateId, vatKind: "EXEMPT" } : plan;
  if (activeRegime() !== "GEN" || plan.vatKind !== "EXEMPT") return plan;
  return (await fieldsOf(sql, customerId))?.tax_free === true ? { taxRateId: "", vatKind: "" } : plan;
}

/** Keeps the certificate on the invoice. An edit of an invoice that still has no tax and the same customer keeps the first text. */
export async function stampTaxFree(sql: Sql, invoiceId: string, input: { note: string; exempt: boolean; keep?: boolean }): Promise<void> {
  if (activeRegime() !== "GEN") return;
  if (!input.exempt) await sql.query("update invoices set tax_free_note = null where id = $1 and tax_free_note is not null", [invoiceId]);
  else if (input.keep) await sql.query("update invoices set tax_free_note = coalesce(tax_free_note, $1) where id = $2", [input.note || null, invoiceId]);
  else await sql.query("update invoices set tax_free_note = $1 where id = $2", [input.note || null, invoiceId]);
}
