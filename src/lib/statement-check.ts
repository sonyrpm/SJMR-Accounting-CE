// Fix 228: the Auditor compares what the customer / vendor statement closes at with the balance stored on the party.
// Pure rules over the saved tables, the same sources and the same signs as the statement reports in server/ledger.ts
// (documents, receipts or payments, credit or debit notes, documents paid at once, manual / imported journal lines).
import { money, moneyHalfUnit } from "./money.ts";
import { partyStatementAmounts } from "./party-statement.ts";

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;
const text = (x: unknown) => String(x ?? "");
const num = (x: unknown) => Number(x ?? 0);

/** Tables the check needs. Without all of them it does not run (a missing table is a coverage gap, never an empty one). */
export const STATEMENT_TABLES = ["customers", "suppliers", "invoices", "purchases", "receipts", "vendor_payments", "credit_notes", "debit_notes", "vouchers", "voucher_lines"] as const;

export function statementCheckAvailable(t: Tables): boolean {
  return STATEMENT_TABLES.every((name) => Array.isArray(t[name]));
}

/** The same rule as isImmediatePay in vat.ts (kept here because the plain script runner cannot load vat.ts; a test pins them equal). */
export function paidAtOnceMethod(method: unknown): boolean {
  const s = String(method || "CREDIT").toUpperCase().replace(/\s+/g, "_");
  return s === "CASH" || s === "BANK_TRANSFER" || s === "BANK" || s === "CARD";
}

const MANUAL_SOURCES = new Set(["Manual", "vyb migration", "QuickBooks"]);

/** Closing balance of every customer's and vendor's statement over all dates. */
export function statementClosings(t: Tables, live: (voucher: Row) => boolean): { customer: Map<string, number>; supplier: Map<string, number> } {
  const customer = new Map<string, number>();
  const supplier = new Map<string, number>();
  const bump = (map: Map<string, number>, id: string, amount: number) => {
    if (id) map.set(id, money((map.get(id) || 0) + amount));
  };
  const cancelled = (row: Row) => text(row.status).toUpperCase() === "CANCELLED";
  for (const i of t.invoices) {
    if (cancelled(i)) continue;
    const id = text(i.customer_id);
    bump(customer, id, num(i.total_amount));
    // paid at once (cash / bank transfer / card): the statement shows the matching "paid" row
    if (paidAtOnceMethod(i.payment_method) && money(num(i.total_amount)) >= moneyHalfUnit()) bump(customer, id, -money(num(i.total_amount)));
  }
  for (const r of t.receipts) bump(customer, text(r.customer_id), -(num(r.amount) + num(r.discount_amount)));
  for (const c of t.credit_notes) bump(customer, text(c.customer_id), -num(c.amount));
  for (const p of t.purchases) {
    if (cancelled(p)) continue;
    const id = text(p.supplier_id);
    bump(supplier, id, num(p.total_amount));
    if (paidAtOnceMethod(p.payment_method) && money(num(p.total_amount)) >= moneyHalfUnit()) bump(supplier, id, -money(num(p.total_amount)));
  }
  for (const r of t.vendor_payments) bump(supplier, text(r.supplier_id), -(num(r.amount) + num(r.discount_amount)));
  for (const d of t.debit_notes) bump(supplier, text(d.supplier_id), -num(d.amount));

  // manual / imported journal lines tagged with the party, one statement row per journal (as the statement groups them)
  const customers = new Set(t.customers.map((r) => text(r.id)));
  const suppliers = new Set(t.suppliers.map((r) => text(r.id)));
  const vouchers = new Map(t.vouchers.map((v) => [text(v.id), v]));
  const perVoucher = new Map<string, { debit: number; credit: number }>();
  for (const l of t.voucher_lines) {
    const party = text(l.party_id);
    if (!party || !(customers.has(party) || suppliers.has(party))) continue;
    const v = vouchers.get(text(l.voucher_id));
    if (!v || !live(v)) continue;
    const source = text(v.source_type).trim();
    if (source && !MANUAL_SOURCES.has(source)) continue;
    const key = `${text(l.voucher_id)}|${party}`;
    const sum = perVoucher.get(key) || { debit: 0, credit: 0 };
    sum.debit += num(l.debit);
    sum.credit += num(l.credit);
    perVoucher.set(key, sum);
  }
  for (const [key, sum] of perVoucher) {
    const party = key.slice(key.indexOf("|") + 1);
    const side = customers.has(party) ? "customer" : "supplier";
    const amounts = partyStatementAmounts(side, sum.debit, sum.credit);
    if (!amounts) continue;
    bump(side === "customer" ? customer : supplier, party, amounts.debit - amounts.credit);
  }
  return { customer, supplier };
}
