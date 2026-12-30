// Fix 274: statement rows of one day follow the time they were saved (first made, first shown); the number only breaks a tie.
// A customer statement of one day: Credit Note CN/0002 was shown above Invoice FZ-INV/2026/0010 although the invoice was made first.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { paidAtOnceLine, periodStatement, statementOrder, type PartyStmtLine } from "./party-statement.ts";
import { isImmediatePay } from "./vat.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("the invoice made first is shown first, although its number sorts after the credit note", () => {
  const rows: PartyStmtLine[] = [
    { id: "c", no: "CN/0002", date: "2026-11-10", debit: 0, credit: 315, kind: "Credit Note", created: "2026-11-10 09:30:00+00" },
    { id: "i", no: "FZ-INV/2026/0010", date: "2026-11-10", debit: 630, credit: 0, kind: "Invoice", created: "2026-11-10 09:00:00+00" },
  ];
  const s = periodStatement(rows, "2026-11-01", "2026-11-10");
  assert.deepEqual(s.lines.map((l) => l.no), ["FZ-INV/2026/0010", "CN/0002"]);
  assert.deepEqual(s.lines.map((l) => l.balance), [630, 315], "the running balance never goes below zero between them");
  assert.equal(s.closing, 315);
});

test("another day always wins over the saved time; no saved time falls back to the number", () => {
  assert.ok(statementOrder({ date: "2026-11-09", no: "Z", created: "2026-11-10 10:00" }, { date: "2026-11-10", no: "A", created: "2026-11-01 10:00" }) < 0);
  assert.ok(statementOrder({ date: "2026-11-10", no: "A" }, { date: "2026-11-10", no: "B" }) < 0);
  assert.ok(statementOrder({ date: "2026-11-10", no: "B", created: "2026-11-10 09:00" }, { date: "2026-11-10", no: "A", created: "2026-11-10 09:00" }) > 0);
});

test("a cash sale's 'paid at sale' row stays right after its invoice", () => {
  const created = "2026-11-10 09:00:00+00";
  const inv: PartyStmtLine = { id: "i", no: "INV-9", date: "2026-11-10", debit: 100, credit: 0, kind: "Invoice", created };
  const paid = paidAtOnceLine({ id: "i", no: "INV-9", date: "2026-11-10", total: 100, method: "CASH", created }, "Paid at sale", isImmediatePay);
  assert.ok(paid);
  const other: PartyStmtLine = { id: "r", no: "RV-1", date: "2026-11-10", debit: 0, credit: 5, kind: "Receipt", created: "2026-11-10 09:00:01+00" };
  const s = periodStatement([other, inv, paid!], "2026-11-01", "2026-11-10");
  assert.deepEqual(s.lines.map((l) => l.kind), ["Invoice", "Paid at sale", "Receipt"]);
});

test("the saved time as text sorts like the time (real PGlite)", async () => {
  const db = new PGlite();
  await db.exec("create table t (id text, created_at timestamptz not null default now())");
  await db.query("insert into t (id, created_at) values ('b', '2026-11-10 10:00:00+00'), ('a', '2026-11-10 09:59:59.5+00'), ('c', '2026-11-10 10:00:00.25+00')");
  const r = await db.query<{ id: string }>("select id from t order by created_at::text");
  assert.deepEqual(r.rows.map((x) => x.id), ["a", "b", "c"]);
  await db.close();
});

test("wiring: every statement and date-ordered report reads the saved time", () => {
  const ledger = read("src/lib/server/ledger.ts");
  assert.equal((ledger.match(/created_at::text as created/g) || []).length, 6, "invoice, receipt, credit note, bill, payment, debit note");
  assert.equal((ledger.match(/min\(v\.created_at\)::text as created/g) || []).length, 2, "party journals");
  assert.equal((ledger.match(/created: asStr\(r\.created\)/g) || []).length, 3);
  assert.equal((ledger.match(/method: r\.payment_method, created: r\.created/g) || []).length, 2);
  for (const o of ["v.voucher_date, v.created_at, v.entry_no", "i.invoice_date, i.created_at, i.invoice_no", "p.purchase_date, p.created_at, p.purchase_no", "cn.credit_date, cn.created_at", "dn.debit_date, dn.created_at", "r.receipt_date, r.created_at", "vp.payment_date, vp.created_at"])
    assert.ok(ledger.includes(o), o);
  assert.match(read("src/lib/server/job-reports.ts"), /v\.voucher_date, v\.created_at, v\.entry_no, l\.id/);
  assert.match(read("src/lib/server/jobs.ts"), /v\.voucher_date, v\.created_at, v\.entry_no/);
  assert.match(read("src/lib/party-statement.ts"), /\[\.\.\.all\]\.sort\(statementOrder\)/);
});
