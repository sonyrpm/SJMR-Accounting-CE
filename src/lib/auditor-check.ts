import { money, moneyDecimals, moneyHalfUnit } from "./money.ts";
import { billBalanceDrift } from "./bill-balance.ts";
import { partyJournalBalances } from "./party-attribution.ts";
import { pdcHoldingSide } from "./pdc-accounts.ts";
import { statementCheckAvailable, statementClosings } from "./statement-check.ts";

export type AuditRow = Record<string, unknown>;
export type AuditTables = Record<string, AuditRow[]>;
export type AuditFinding = { severity: "error" | "warning"; check: string; type: string; id: string; reference: string; detail: string };
/** "notChecked": this audit has no check for the area (so a clean result says nothing about it); not counted as an incomplete section. */
export type AuditCoverage = { name: string; status: "checked" | "restricted" | "unavailable" | "notChecked"; rows: number; detail: string };
export type AuditResult = {
  generatedAt: string; scope: string; coverage: AuditCoverage[]; findings: AuditFinding[];
  errors: number; warnings: number; incomplete: number; notCovered: number; status: string;
  vouchers: number; lines: number; liveVouchers: number; debit: number; credit: number; difference: number;
  balances: { code: string; name: string; type: string; debit: number; credit: number; balance: number }[];
  journals: { id: string; number: string; date: string; source: string; sourceId: string; status: string; debit: number; credit: number; difference: number; reversalOf: string; replacedBy: string }[];
};
const text = (x: unknown) => String(x ?? "");
const num = (x: unknown) => Number(x ?? 0);
/** Money shown in a finding message: rounded to the currency decimals, never a float tail (2525.0200000000004 -> 2525.02). */
export const auditAmount = (x: unknown) => { const n = money(num(x)); return (Object.is(n, -0) ? 0 : n).toFixed(moneyDecimals()); };
const inactive = (row: AuditRow) => ["CANCELLED", "VOID", "REVERSED", "DRAFT"].includes(text(row.status).toUpperCase());
export const auditLiveVoucher = (v: AuditRow) => !v.reversed_by && !v.reversal_of && !["REVERSAL", "PAYROLL_REV"].includes(text(v.voucher_type)) && !["REVERSED", "VOID", "CANCELLED"].includes(text(v.status)) && text(v.journal_kind) !== "REVERSAL";

/** Select-only diagnostics. Missing/restricted inputs are coverage gaps, never successful checks. */
export function checkAuditTables(t: AuditTables, coverage: AuditCoverage[], generatedAt = new Date().toISOString()): AuditResult {
  const findings: AuditFinding[] = [];
  const tolerance = moneyHalfUnit();
  const differs = (n: number) => Math.abs(n) >= tolerance;
  const add = (severity: AuditFinding["severity"], check: string, type: string, row: AuditRow, detail: string, reference = "") => findings.push({ severity, check, type, id: text(row.id), reference: reference || text(row.invoice_no || row.supplier_inv_no || row.receipt_no || row.payment_no || row.credit_note_no || row.debit_note_no || row.entry_no || row.code || row.id), detail });
  const vouchers = t.vouchers || [], lines = t.voucher_lines || [];
  const byVoucher = new Map(vouchers.map(v => [text(v.id), v]));
  const byAccount = new Map((t.accounts || []).map(a => [text(a.code), a]));
  const sums = new Map<string, { debit: number; credit: number; count: number }>();
  const balances = new Map<string, { code: string; name: string; type: string; debit: number; credit: number; balance: number }>();
  let debit = 0, credit = 0;
  if (t.vouchers && t.voucher_lines && t.accounts) {
    for (const l of lines) {
      const v = byVoucher.get(text(l.voucher_id));
      if (!v) { add("error", "Orphan journal line", "Voucher", { id: l.voucher_id }, `Line ${text(l.id)} has no parent journal.`); continue; }
      const dr = num(l.debit), cr = num(l.credit);
      if (!Number.isFinite(dr) || !Number.isFinite(cr) || dr < 0 || cr < 0 || (dr > 0 && cr > 0)) {
        add("error", "Invalid journal amount", "Voucher", v, `Line ${text(l.id)} contains invalid debit/credit values.`); continue;
      }
      const s = sums.get(text(v.id)) || { debit: 0, credit: 0, count: 0 };
      s.debit += dr; s.credit += cr; s.count++; sums.set(text(v.id), s);
      const a = byAccount.get(text(l.account_code));
      if (!a) add("error", "Missing account", "Voucher", v, `Account ${text(l.account_code)} is absent from the chart.`);
      if (!auditLiveVoucher(v)) continue;
      debit += dr; credit += cr;
      const code = text(l.account_code);
      const b = balances.get(code) || { code, name: text(a?.name || l.account_name), type: text(a?.type), debit: 0, credit: 0, balance: 0 };
      b.debit += dr; b.credit += cr; balances.set(code, b);
    }
    const sources = new Map<string, AuditRow>();
    for (const v of vouchers) {
      const sum = sums.get(text(v.id));
      if (!sum?.count) add("error", "Empty journal", "Voucher", v, "Journal has no valid lines.");
      else if (differs(sum.debit - sum.credit)) add("error", "Unbalanced journal", "Voucher", v, `Debit ${auditAmount(sum.debit)}; credit ${auditAmount(sum.credit)}; difference ${auditAmount(sum.debit - sum.credit)}.`);
      for (const field of ["reversal_of", "reversed_by", "replaced_by"]) if (v[field] && !byVoucher.has(text(v[field]))) add("warning", "Broken journal history", "Voucher", v, `${field} refers to missing journal ${text(v[field])}.`);
      if (!auditLiveVoucher(v)) continue;
      if (v.source_id && ["Invoice", "Purchase", "Receipt", "VendorPayment", "CreditNote", "DebitNote", "TaxReturnSettlement", "TaxReturnPayment", "TaxReturnAdjustment"].includes(text(v.source_type))) {
        const key = `${text(v.source_type)}:${text(v.source_id)}`;
        const old = sources.get(key);
        if (old) add("error", "Duplicate live posting", "Voucher", v, `Same source as journal ${text(old.entry_no || old.id)}: ${key}.`);
        else sources.set(key, v);
      }
    }
    if (differs(debit - credit)) add("error", "Trial Balance difference", "Accounts", {}, `Live debits minus credits: ${auditAmount(debit - credit)}.`, "Trial Balance");
  }
  const docs = [
    { table: "invoices", party: "customers", fk: "customer_id", type: "Invoice", number: "invoice_no", source: "Invoice" },
    { table: "purchases", party: "suppliers", fk: "supplier_id", type: "Purchase", number: "supplier_inv_no", source: "Purchase" },
    { table: "receipts", party: "customers", fk: "customer_id", type: "Receipt", number: "receipt_no", source: "Receipt" },
    { table: "vendor_payments", party: "suppliers", fk: "supplier_id", type: "VendorPayment", number: "payment_no", source: "VendorPayment" },
    { table: "credit_notes", party: "customers", fk: "customer_id", type: "CreditNote", number: "credit_note_no", source: "CreditNote" },
    { table: "debit_notes", party: "suppliers", fk: "supplier_id", type: "DebitNote", number: "debit_note_no", source: "DebitNote" },
  ];
  const sourceCounts = new Map<string, number>();
  for (const v of vouchers) if (auditLiveVoucher(v)) { const key = `${text(v.source_type)}:${text(v.source_id)}`; sourceCounts.set(key, (sourceCounts.get(key) || 0) + 1); }
  for (const spec of docs) {
    if (!t[spec.table]) continue;
    const parties = new Set((t[spec.party] || []).map(p => text(p.id)));
    const seen = new Set<string>();
    for (const row of t[spec.table]) {
      if (inactive(row)) continue;
      const ref = text(row[spec.number]).trim();
      if (!ref) add("warning", "Missing document reference", spec.type, row, "Document reference was not recorded.");
      const key = `${text(row[spec.fk])}:${ref.toLowerCase()}`;
      if (ref && seen.has(key)) add("warning", "Repeated document reference", spec.type, row, "Same party and document reference occur more than once. Review before treating this as a duplicate.", ref);
      seen.add(key);
      if (t[spec.party] && !parties.has(text(row[spec.fk]))) add("error", "Missing party", spec.type, row, `Linked party ${text(row[spec.fk]) || "(blank)"} was not found.`, ref);
      if (t.vouchers && !sourceCounts.has(`${spec.source}:${text(row.id)}`)) add("warning", "No linked live journal", spec.type, row, "No live source journal was found. Legacy/imported or zero-value documents need review; do not repost automatically.", ref);
      if (spec.table === "purchases" && differs(billBalanceDrift(row))) add("error", "Bill balance mismatch", spec.type, row, `Stored balance differs from total less paid and debit notes by ${billBalanceDrift(row)}.`, ref);
      if (spec.table === "invoices") {
        const expected = money(Math.max(0, num(row.total_amount) - Math.max(0, num(row.paid_amount)) - Math.max(0, num(row.credit_amount))));
        if (differs(num(row.balance) - expected)) add("error", "Invoice balance mismatch", spec.type, row, `Stored ${auditAmount(row.balance)}; expected ${auditAmount(expected)} from recorded paid/credit amounts.`, ref);
      }
    }
  }
  const allocations = [
    { table: "receipt_allocations", payments: "receipts", docs: "invoices", paymentKey: "receipt_id", docKey: "invoice_id", type: "Receipt" },
    { table: "vendor_payment_allocations", payments: "vendor_payments", docs: "purchases", paymentKey: "payment_id", docKey: "purchase_id", type: "VendorPayment" },
  ];
  for (const spec of allocations) {
    if (!t[spec.table] || !t[spec.payments] || !t[spec.docs]) continue;
    const pays = new Map(t[spec.payments].map(r => [text(r.id), r]));
    const documents = new Map(t[spec.docs].map(r => [text(r.id), r]));
    const used = new Map<string, number>();
    for (const a of t[spec.table]) {
      const p = pays.get(text(a[spec.paymentKey])), doc = documents.get(text(a[spec.docKey]));
      if (!p || !doc) { add("error", "Orphan payment allocation", spec.type, { id: a[spec.paymentKey] }, `Allocation ${text(a.id)} has a missing payment or document.`); continue; }
      const amount = num(a.amount);
      if (!Number.isFinite(amount) || amount < 0) add("error", "Invalid allocation", spec.type, p, `Allocation ${text(a.id)} has an invalid amount.`);
      else used.set(text(p.id), (used.get(text(p.id)) || 0) + amount);
      if (["BOUNCED", "CANCELLED"].includes(text(p.pdc_status))) add("warning", "Inactive cheque allocation", spec.type, p, `Cheque ${text(p.cheque_no)} is ${text(p.pdc_status)} and still has document links.`);
      const field = spec.type === "Receipt" ? "customer_id" : "supplier_id";
      if (text(p[field]) !== text(doc[field])) add("error", "Allocation party mismatch", spec.type, p, "Payment and allocated document belong to different parties.");
    }
    for (const [id, amount] of used) { const p = pays.get(id)!; if (amount - num(p.amount) - num(p.discount_amount) >= tolerance) add("error", "Overallocated payment", spec.type, p, `Allocated ${auditAmount(amount)} exceeds payment plus discount ${auditAmount(num(p.amount) + num(p.discount_amount))}.`); }
  }
  for (const i of t.items || []) if (num(i.stock_qty) < -0.0000001) add("warning", "Negative stock", "Item", i, `Current quantity is ${text(i.stock_qty)}. Review movements and shortages.`);
  const itemIds = new Set((t.items || []).map(r => text(r.id)));
  for (const m of t.stock_movements || []) if (t.items && !itemIds.has(text(m.item_id))) add("error", "Orphan stock movement", "Item", { id: m.item_id }, `Movement ${text(m.id)} has no inventory item.`);
  if (t.vouchers && t.voucher_lines) {
    // Tagged lines count by their tag; untagged AR/AP lines of document journals count for the source document's party.
    const partyBalances = partyJournalBalances(lines.filter(l => auditLiveVoucher(byVoucher.get(text(l.voucher_id)) || { status: "VOID" })), byVoucher, t);
    for (const [table, side] of [["customers", "customer"], ["suppliers", "supplier"]] as const) {
      const journal = partyBalances[side];
      for (const party of t[table] || []) if (party.balance != null && differs(num(party.balance) - (journal.get(text(party.id)) || 0))) add("warning", "Party balance review", side, party, `Stored balance ${auditAmount(party.balance)}; live journal balance ${auditAmount(journal.get(text(party.id)) || 0)} (party-tagged lines plus document journals). Review legacy journals and opening balances before correcting anything.`, text(party.customer_code || party.supplier_code || party.id));
    }
    // Fix 228: the statement a customer or vendor receives must close at the balance stored on the party.
    if (statementCheckAvailable(t)) {
      const closings = statementClosings(t, auditLiveVoucher);
      let compared = 0;
      for (const [table, side] of [["customers", "customer"], ["suppliers", "supplier"]] as const) {
        for (const party of t[table] || []) {
          if (party.balance == null) continue;
          compared++;
          const closing = closings[side].get(text(party.id)) || 0;
          if (differs(num(party.balance) - closing)) add("warning", "Statement balance review", side, party, `The statement closes at ${auditAmount(closing)}; the stored balance is ${auditAmount(party.balance)}. Open the statement and compare it with the documents.`, text(party.customer_code || party.supplier_code || party.id));
        }
      }
      coverage.push({ name: "Customer and vendor statements against stored balances", status: "checked", rows: compared, detail: "Each statement is worked out from the saved documents, receipts or payments, notes and journals, and its closing balance is compared with the balance stored on the customer or vendor." });
    } else if (t.customers || t.suppliers) coverage.push({ name: "Customer and vendor statements against stored balances", status: "unavailable", rows: 0, detail: "The check needs all its source tables and their existing permissions. No missing input was treated as an empty table." });
    const settlements = new Set((t.tax_return_settlements || []).filter(r => !r.voided_at).map(r => text(r.id)));
    for (const table of ["tax_return_settlements", "tax_return_payments", "tax_return_adjustments"]) for (const r of t[table] || []) {
      if (r.voided_at) continue;
      const v = byVoucher.get(text(r.journal_id));
      if (!v) add("error", "Tax record journal missing", "Voucher", { id: r.journal_id }, `Active ${table} record ${text(r.id)} has no linked journal.`, text(r.reference || r.journal_id || r.id));
      else if (!auditLiveVoucher(v)) add("warning", "Tax record links journal history", "Voucher", v, `Active ${table} record ${text(r.id)} points to a reversal/replaced journal. Review its status.`);
      if (r.settlement_id && t.tax_return_settlements && !settlements.has(text(r.settlement_id))) add("warning", "Tax record return link", "Voucher", v || { id: r.journal_id }, `Tax record ${text(r.id)} points to a missing or voided return.`);
    }
  }
  // Cheques: a cleared, bounced or cancelled cheque must point to a live journal that really moves the holding account
  // (receivable cheque: credit to the holding account; payable cheque: debit to it), by at least the cheque amount.
  if (t.vouchers && t.voucher_lines && t.accounts) {
    const holding = new Map<string, "in" | "out">();
    for (const a of t.accounts) {
      const side = pdcHoldingSide({ code: text(a.code), name: text(a.name), type: text(a.type), reportGroup: text(a.report_group), accountKind: text(a.account_kind) });
      if (side) holding.set(text(a.code), side);
    }
    const moved = new Map<string, { in: number; out: number }>();
    for (const l of lines) {
      const side = holding.get(text(l.account_code));
      if (!side) continue;
      const slot = moved.get(text(l.voucher_id)) || { in: 0, out: 0 };
      if (side === "in") slot.in += num(l.credit) - num(l.debit);
      else slot.out += num(l.debit) - num(l.credit);
      moved.set(text(l.voucher_id), slot);
    }
    const claimed = new Map<string, number>();
    for (const [table, side, type] of [["receipts", "in", "Receipt"], ["vendor_payments", "out", "VendorPayment"]] as const) {
      for (const row of t[table] || []) {
        const status = text(row.pdc_status).toUpperCase();
        if (!["CLEARED", "BOUNCED", "CANCELLED"].includes(status)) continue;
        const ref = text(row.receipt_no || row.payment_no);
        const jv = byVoucher.get(text(row.pdc_status_jv_id));
        if (!text(row.pdc_status_jv_id)) add("warning", "Cheque status journal not recorded", type, row, `Cheque ${text(row.cheque_no)} is ${status} but no status journal is recorded (older or imported cheque). Review it by hand.`, ref);
        else if (!jv) add("error", "Cheque status journal missing", type, row, `Cheque ${text(row.cheque_no)} is ${status} but its status journal ${text(row.pdc_status_jv_id)} was not found.`, ref);
        else if (!auditLiveVoucher(jv)) add("warning", "Cheque status journal replaced", type, row, `Cheque ${text(row.cheque_no)} is ${status}; its status journal is reversed or replaced. Review the cheque.`, ref);
        else if (num(moved.get(text(jv.id))?.[side]) < num(row.amount) - tolerance) add("error", "Cheque status journal does not clear the holding account", type, row, `Cheque ${text(row.cheque_no)} (${auditAmount(row.amount)}) is ${status}, but journal ${text(jv.entry_no || jv.id)} moves only ${auditAmount(moved.get(text(jv.id))?.[side] || 0)} on the cheque holding account.`, ref);
        if (jv && auditLiveVoucher(jv)) {
          const key = `${side}:${text(jv.id)}`;
          const total = (claimed.get(key) || 0) + num(row.amount);
          claimed.set(key, total);
          if (total > num(moved.get(text(jv.id))?.[side]) + tolerance && total > num(row.amount) + tolerance) add("error", "Cheque status journal over-allocated", type, row, `Cheques linked to journal ${text(jv.entry_no || jv.id)} total ${auditAmount(total)}, but its holding-account movement is only ${auditAmount(moved.get(text(jv.id))?.[side] || 0)}.`, ref);
        }
      }
    }
  }
  const errors = findings.filter(f => f.severity === "error").length;
  const warnings = findings.length - errors, incomplete = coverage.filter(c => c.status !== "checked" && c.status !== "notChecked").length, notCovered = coverage.filter(c => c.status === "notChecked").length;
  return { generatedAt, scope: "All available transactions in the open company; current recorded books, including historical dates.", coverage, findings, errors, warnings, incomplete, notCovered,
    status: incomplete ? "Incomplete — review coverage" : errors ? "Errors found" : warnings ? "Review warnings" : "No issues found by these checks",
    vouchers: vouchers.length, lines: lines.length, liveVouchers: vouchers.filter(auditLiveVoucher).length, debit: money(debit), credit: money(credit), difference: money(debit - credit),
    journals: vouchers.map(v => { const s = sums.get(text(v.id)); return { id: text(v.id), number: text(v.entry_no || v.id), date: text(v.voucher_date).slice(0,10), source: text(v.source_type), sourceId: text(v.source_id), status: auditLiveVoucher(v) ? "Live" : "History / reversal", debit: money(s?.debit || 0), credit: money(s?.credit || 0), difference: money((s?.debit || 0) - (s?.credit || 0)), reversalOf: text(v.reversal_of), replacedBy: text(v.replaced_by) }; }),
    balances: [...balances.values()].map(b => ({ ...b, debit: money(b.debit), credit: money(b.credit), balance: money(b.debit - b.credit) })).sort((a,b) => a.code.localeCompare(b.code, undefined, { numeric: true })) };
}

export type AuditTaxDifference = { docType: string; docId: string; field: string; stored: unknown; expected: unknown };

/** Fix 166: documents the QuickBooks import made (their note starts with "QuickBooks "), as `type:id`. */
export function quickBooksDocKeys(tables: Record<string, Array<Record<string, unknown>> | undefined>): Set<string> {
  const out = new Set<string>();
  const kinds: Array<[string, string]> = [["invoices", "invoice"], ["purchases", "purchase"], ["credit_notes", "credit_note"], ["debit_notes", "debit_note"]];
  for (const [table, type] of kinds) {
    for (const row of tables[table] || []) if (/^QuickBooks /.test(String(row.notes ?? ""))) out.add(`${type}:${String(row.id)}`);
  }
  return out;
}

/** True when a tax finding is on a document QuickBooks made: its own VAT figure was kept at import, so this is a warning to read, not an error. */
export function isQuickBooksFigure(d: { docType: string; docId: string }, keys: Set<string>): boolean {
  return keys.has(`${d.docType}:${d.docId}`);
}

/**
 * Line VAT rounding that cancels inside its document is not a finding. VAT-inclusive pricing rounds each line to the fils, so one
 * line can be 0.01 low and another 0.01 high while the document VAT is exact. A line difference is dropped only when it is within
 * 0.01, every line difference of that document is within 0.01, they net to zero (within 0.005), and the document VAT itself has
 * no difference. Document vat_amount / total_amount differences and any line difference above 0.01 are always kept.
 */
export function netLineVatRounding<T extends AuditTaxDifference>(differences: T[]): { kept: T[]; cancelled: number } {
  const lineVat = /^line \d+ vat_amount$/;
  const delta = (d: T) => (typeof d.stored === "number" && typeof d.expected === "number" ? d.stored - d.expected : NaN);
  const byDoc = new Map<string, T[]>();
  for (const d of differences) {
    const key = `${d.docType}:${d.docId}`;
    byDoc.set(key, [...(byDoc.get(key) || []), d]);
  }
  const drop = new Set<T>();
  for (const list of byDoc.values()) {
    const lines = list.filter((d) => lineVat.test(d.field));
    if (!lines.length || list.some((d) => d.field === "vat_amount")) continue;
    if (!lines.every((d) => Number.isFinite(delta(d)) && Math.abs(delta(d)) <= 0.01 + 1e-9)) continue;
    if (Math.abs(lines.reduce((sum, d) => sum + delta(d), 0)) >= moneyHalfUnit()) continue;
    for (const d of lines) drop.add(d);
  }
  return { kept: differences.filter((d) => !drop.has(d)), cancelled: drop.size };
}
