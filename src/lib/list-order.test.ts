import assert from "node:assert/strict";
import { compareDocNo, compareList, sqlListOrder, sortRows } from "./list-order.ts";

assert.ok(compareDocNo("INV-9", "INV-10") < 0);
assert.ok(compareDocNo("INV-10", "INV-100") < 0);
assert.ok(compareDocNo("2026/0009", "2026/0010") < 0);
assert.ok(compareList(9, 10, "number") < 0);
assert.ok(compareList(10, 100, "number") < 0);
assert.ok(compareList("", "A", "text", "desc") > 0);
assert.ok(compareList(null, 5, "number", "desc") > 0);
assert.equal(compareList("PAID", "ISSUED", "status") > 0, true);

const rows = [
  { id: "b", no: "INV-10", total: 5 },
  { id: "a", no: "INV-9", total: 100 },
  { id: "c", no: "", total: 1 },
];
assert.deepEqual(sortRows(rows, (row) => row.no, "doc", "asc").map((row) => row.id), ["a", "b", "c"]);
assert.deepEqual(sortRows(rows, (row) => row.total, "number", "desc").map((row) => row.id), ["a", "b", "c"]);

const cols = {
  total: { sql: "i.total_amount", kind: "number" as const },
  invoice: { sql: "i.invoice_no", kind: "doc" as const },
  customer: { sql: "c.name", kind: "text" as const },
};
const fallback = "i.invoice_date desc nulls last, i.id asc";
assert.equal(sqlListOrder("", "asc", cols, fallback), fallback);
assert.equal(sqlListOrder("total; drop table invoices", "asc", cols, fallback), fallback);
assert.equal(sqlListOrder("missing", "asc", cols, fallback), fallback);
const byTotal = sqlListOrder("total", "desc; delete from invoices", cols, fallback);
assert.match(byTotal, /i\.total_amount desc nulls last/);
assert.doesNotMatch(byTotal, /delete|drop/i);
const byNo = sqlListOrder("invoice", "asc", cols, fallback);
assert.match(byNo, /regexp_replace/);
assert.match(byNo, /i\.invoice_no asc/);
assert.match(sqlListOrder("customer", "asc", cols, fallback), /lower\(c\.name::text\) asc/);
const byDebit = sqlListOrder("debit", "desc", { debit: { sql: "sum(l.debit)", kind: "number" } }, fallback);
assert.match(byDebit, /sum\(l\.debit\) desc nulls last/);
assert.equal(sqlListOrder("bad", "asc", { bad: { sql: "sum(l.debit); drop table vouchers", kind: "number" } }, fallback), fallback);
