// Fix 228: a customer / vendor statement shows a sale or purchase that was paid at once (cash, bank transfer, card) as paid.
// Example: the statement closed at 1,312.50 while the customer balance, the books and
// the open invoices said the customer owed nothing more than the credit it had: invoice 2026/0019 was a CASH sale.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { paidAtOnceLine, periodStatement, type PartyStmtLine } from "./party-statement.ts";
import { isImmediatePay } from "./vat.ts";
import { paidAtOnceMethod, statementClosings } from "./statement-check.ts";
import { checkAuditTables, auditLiveVoucher, type AuditTables } from "./auditor-check.ts";

type Inv = { id: string; no: string; date: string; total: number; method: string };

// the seven invoices, four receipts and four credit notes of the example
const invoices: Inv[] = [
  { id: "i1", no: "2026/0001", date: "2026-10-13", total: 2625, method: "CREDIT" },
  { id: "i3", no: "2026/0003", date: "2026-10-20", total: 1312.5, method: "CREDIT" },
  { id: "i5", no: "2026/0005", date: "2026-10-20", total: 945, method: "CREDIT" },
  { id: "i19", no: "2026/0019", date: "2026-10-28", total: 1312.5, method: "CASH" },
  { id: "i21", no: "2026/0021", date: "2026-10-28", total: 498.75, method: "CREDIT" },
  { id: "i28", no: "2026/0028", date: "2026-10-28", total: 1312.5, method: "CREDIT" },
  { id: "i31", no: "2026/0031", date: "2026-10-28", total: 1312.5, method: "CREDIT" },
];
const credits: Array<[string, string, number]> = [
  ["RV-456", "2026-10-13", 2000], ["RV-0458", "2026-10-20", 625], ["RV-0460", "2026-10-21", 2257.5], ["RV-0467", "2026-10-28", 2126.25],
  ["CN/0001", "2026-10-23", 236.25], ["CN/0002", "2026-10-23", 262.5], ["CN/0003", "2026-10-23", 262.5], ["CN/0005", "2026-10-24", 236.25],
];
const STORED_BALANCE = 0; // what the customer record holds (cash sales never add to it)

function lines(withPaidAtOnce: boolean): PartyStmtLine[] {
  const out: PartyStmtLine[] = invoices.map((i) => ({ id: i.id, no: i.no, date: i.date, debit: i.total, credit: 0, kind: "Invoice" }));
  if (withPaidAtOnce) {
    for (const i of invoices) {
      const row = paidAtOnceLine({ id: i.id, no: i.no, date: i.date, total: i.total, method: i.method }, "Paid at sale", isImmediatePay);
      if (row) out.push(row);
    }
  }
  credits.forEach(([no, date, amount], n) => out.push({ id: `c${n}`, no, date, debit: 0, credit: amount, kind: no.startsWith("RV") ? "Receipt" : "Credit Note" }));
  return out;
}

test("the old statement closed 1,312.50 too high: the cash sale was counted as unpaid", () => {
  assert.equal(periodStatement(lines(false), "2026-10-01", "2026-10-28").closing, 1312.5);
});

test("with the paid-at-once row the statement closes at the customer balance", () => {
  const result = periodStatement(lines(true), "2026-10-01", "2026-10-28");
  assert.equal(result.closing, STORED_BALANCE);
  const rows = result.lines.filter((l) => l.no === "2026/0019");
  assert.deepEqual(rows.map((l) => [l.kind, l.debit, l.credit]), [["Invoice", 1312.5, 0], ["Paid at sale", 0, 1312.5]]);
  assert.equal(rows[1].balance, rows[0].balance - 1312.5);
});

test("only a document paid at once gets the row; zero totals get none", () => {
  const credit = paidAtOnceLine({ id: "x", no: "A", date: "2026-10-01", total: 100, method: "CREDIT" }, "Paid at sale", isImmediatePay);
  assert.equal(credit, null);
  for (const method of ["CASH", "BANK_TRANSFER", "CARD"]) {
    assert.equal(paidAtOnceLine({ id: "x", no: "A", date: "2026-10-01", total: 100, method }, "Paid at sale", isImmediatePay)?.credit, 100);
  }
  assert.equal(paidAtOnceLine({ id: "x", no: "A", date: "2026-10-01", total: 0, method: "CASH" }, "Paid at sale", isImmediatePay), null);
  assert.equal(paidAtOnceLine({ id: "x", no: "A", date: "2026-10-01", total: 100, method: "CHEQUE" }, "Paid at sale", isImmediatePay), null);
});

test("wiring: the customer statement and the vendor statement both add the row", () => {
  const src = readFileSync(new URL("./server/ledger.ts", import.meta.url), "utf8");
  assert.match(src, /paidAtOnceLine\(\{ id: r\.id, no: r\.no, date: r\.date, total: r\.debit, method: r\.payment_method, created: r\.created \}, "Paid at sale", isImmediatePay\)/);
  assert.match(src, /paidAtOnceLine\(\{ id: r\.id, no: r\.no, date: r\.date, total: r\.debit, method: r\.payment_method, created: r\.created \}, "Paid at purchase", isImmediatePay\)/);
  assert.match(src, /'Invoice' as kind, payment_method/);
  assert.match(src, /'Purchase' as kind, payment_method/);
});

test("the Auditor's copy of the paid-at-once rule equals isImmediatePay", () => {
  for (const method of ["CASH", "cash", "Bank Transfer", "BANK_TRANSFER", "BANK", "CARD", "card", "CHEQUE", "PDC", "CREDIT", "", null, undefined, "other"]) {
    assert.equal(paidAtOnceMethod(method), isImmediatePay(method as string | null | undefined), String(method));
  }
});

function auditTables(): AuditTables {
  const base = {
    customers: [{ id: "c1", customer_code: "CA101", name: "Test", balance: 0 }, { id: "c2", customer_code: "CA102", name: "Other", balance: 500 }],
    suppliers: [{ id: "s1", supplier_code: "V1", name: "Vendor", balance: 0 }],
    invoices: invoices.map((i) => ({ id: i.id, customer_id: "c1", invoice_no: i.no, invoice_date: i.date, total_amount: i.total, payment_method: i.method, status: "PAID" })),
    purchases: [{ id: "p1", supplier_id: "s1", supplier_inv_no: "B1", purchase_date: "2026-10-02", total_amount: 200, payment_method: "CASH", status: "PAID" }],
    receipts: credits.filter(([no]) => no.startsWith("RV")).map(([no, date, amount], n) => ({ id: `r${n}`, customer_id: "c1", receipt_no: no, receipt_date: date, amount, discount_amount: 0 })),
    vendor_payments: [],
    credit_notes: credits.filter(([no]) => no.startsWith("CN")).map(([no, date, amount], n) => ({ id: `n${n}`, customer_id: "c1", credit_note_no: no, credit_date: date, amount })),
    debit_notes: [],
    vouchers: [{ id: "v1", status: "ACTIVE", source_type: "Manual", voucher_date: "2026-10-03" }, { id: "v2", status: "ACTIVE", reversed_by: "x", source_type: "Manual", voucher_date: "2026-10-03" }],
    voucher_lines: [
      { id: "l1", voucher_id: "v1", account_code: "2000", debit: 500, credit: 0, party_id: "c2" },
      { id: "l2", voucher_id: "v1", account_code: "9004", debit: 0, credit: 500 },
      { id: "l3", voucher_id: "v2", account_code: "2000", debit: 70, credit: 0, party_id: "c2" },
    ],
    accounts: [],
  };
  return base as unknown as AuditTables;
}

test("the Auditor works out each statement's closing balance (cash sale paid, manual journals counted, reversed journals not)", () => {
  const closings = statementClosings(auditTables(), auditLiveVoucher);
  assert.equal(closings.customer.get("c1"), 0);
  assert.equal(closings.customer.get("c2"), 500);
  assert.equal(closings.supplier.get("s1"), 0);
});

test("Statement balance review: a statement that closes away from the stored balance is a warning; matching ones are quiet", () => {
  const ok = checkAuditTables(auditTables(), []);
  assert.equal(ok.findings.filter((f) => f.check === "Statement balance review").length, 0);
  assert.ok(ok.coverage.some((c) => c.name === "Customer and vendor statements against stored balances" && c.status === "checked" && c.rows === 3));
  const wrong = auditTables();
  (wrong.customers[0] as Record<string, unknown>).balance = 1312.5;
  const found = checkAuditTables(wrong, []).findings.filter((f) => f.check === "Statement balance review");
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, "warning");
  assert.equal(found[0].type, "customer");
  assert.equal(found[0].reference, "CA101");
  assert.match(found[0].detail, /statement closes at 0\.00; the stored balance is 1312\.50/);
});

test("a missing source table is a coverage gap, not an empty table", () => {
  const t = auditTables();
  delete (t as Record<string, unknown>).debit_notes;
  const result = checkAuditTables(t, []);
  assert.ok(result.coverage.some((c) => c.name === "Customer and vendor statements against stored balances" && c.status === "unavailable"));
});
