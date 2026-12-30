// Fix 701: the Accounts list totals the live journal lines per account code before joining them to the chart.
// Same debit, credit and line count as the old join-then-group query, on a real PGlite database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const ledger = readFileSync("src/lib/server/ledger.ts", "utf8");
const journal = readFileSync("src/lib/journal.ts", "utf8");
const block = ledger.slice(ledger.indexOf("export const listAccounts"), ledger.indexOf("export const accountLedger"));
const LIVE = journal.match(/export const LIVE_VOUCHER_SQL = `([^`]+)`/)[1];

const oldSql = (where = "") => `select a.*, coalesce(sum(vl.debit),0) as debit, coalesce(sum(vl.credit),0) as credit, count(vl.id)::int as line_count
  from accounts a left join (select l.account_code, l.debit, l.credit, l.id from voucher_lines l join vouchers v on v.id = l.voucher_id where ${LIVE}) vl
  on vl.account_code = a.code ${where} group by a.id order by a.code`;
const newSql = (where = "") => `select a.*, coalesce(vl.debit,0) as debit, coalesce(vl.credit,0) as credit, coalesce(vl.line_count,0)::int as line_count
  from accounts a left join (select l.account_code, sum(l.debit) as debit, sum(l.credit) as credit, count(l.id)::int as line_count
  from voucher_lines l join vouchers v on v.id = l.voucher_id where ${LIVE} group by l.account_code) vl
  on vl.account_code = a.code ${where} order by a.code`;

test("the Accounts list groups the journal lines by account before the join", () => {
  assert.match(block, /Fix 701/);
  assert.match(block, /sum\(l\.debit\) as debit, sum\(l\.credit\) as credit, count\(l\.id\)::int as line_count/);
  assert.match(block, /group by l\.account_code\n\s*\) vl on vl\.account_code = a\.code/);
  assert.equal((block.match(/coalesce\(vl\.line_count,0\)::int as line_count/g) || []).length, 2);
  assert.doesNotMatch(block, /group by a\.id/);
  assert.doesNotMatch(block, /sum\(vl\.debit\)/);
});

test("old and new queries give the same totals, counts and order (reversed, void and blank lines included)", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create table accounts (id text primary key, code text unique, name text, type text);
      create table vouchers (id text primary key, voucher_type text, status text, reversed_by text, reversal_of text, journal_kind text);
      create table voucher_lines (id text primary key, voucher_id text, account_code text, debit double precision, credit double precision);`);
    const accounts = [["a1", "1000", "Cash", "ASSET"], ["a2", "2000", "Receivable", "ASSET"], ["a3", "10000", "Sales", "REVENUE"], ["a4", "6014", "VAT", "LIABILITY"], ["a5", "9999", "Unused", "EXPENSE"]];
    for (const a of accounts) await db.query("insert into accounts values ($1,$2,$3,$4)", a);
    const vouchers = [["v1", "Sales", "POSTED", null, null, null], ["v2", "Receipt", null, "", "", ""], ["v3", "Sales", "POSTED", "v4", null, null], ["v4", "REVERSAL", "POSTED", null, "v3", "REVERSAL"],
      ["v5", "Sales", "VOID", null, null, null], ["v6", "Journal", "CANCELLED", null, null, null], ["v7", "PAYROLL_REV", "POSTED", null, null, null], ["v8", "Journal", "POSTED", null, null, null]];
    for (const v of vouchers) await db.query("insert into vouchers values ($1,$2,$3,$4,$5,$6)", v);
    let n = 0;
    const line = (v, code, dr, cr) => db.query("insert into voucher_lines values ($1,$2,$3,$4,$5)", [`l${++n}`, v, code, dr, cr]);
    for (const v of ["v1", "v3", "v4", "v5", "v6", "v7", "v8"]) { await line(v, "2000", 105.1, 0); await line(v, "10000", 0, 100.1); await line(v, "6014", 0, 5); }
    await line("v2", "1000", 105.1, 0); await line("v2", "2000", 0, 105.1);
    await line("v8", "1000", null, null); await line("v8", "7777", 3, 0); await line("missing-voucher", "1000", 50, 0);
    for (let i = 0; i < 200; i++) await line("v1", "1000", 0.1, 0.07);
    for (const where of ["", "where a.code ilike '%0%' or a.name ilike '%0%'", "where a.code ilike '%cash%' or a.name ilike '%cash%'"]) {
      const before = (await db.query(oldSql(where))).rows;
      const after = (await db.query(newSql(where))).rows;
      assert.equal(after.length, before.length);
      for (let i = 0; i < before.length; i++) {
        assert.equal(after[i].code, before[i].code);
        assert.equal(after[i].line_count, before[i].line_count);
        assert.ok(Math.abs(Number(after[i].debit) - Number(before[i].debit)) < 1e-9, `debit ${before[i].code}`);
        assert.ok(Math.abs(Number(after[i].credit) - Number(before[i].credit)) < 1e-9, `credit ${before[i].code}`);
      }
    }
    const unused = (await db.query(newSql())).rows.find((r) => r.code === "9999");
    assert.deepEqual([Number(unused.debit), Number(unused.credit), unused.line_count], [0, 0, 0]);
  } finally {
    await db.close();
  }
});
