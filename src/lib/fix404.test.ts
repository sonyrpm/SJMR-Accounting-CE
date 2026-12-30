import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { AC, postCreditNoteJournal, postDebitNoteJournal, postInvoiceJournal, postPurchaseJournal } from "./journal.ts";
import { money } from "./money.ts";
import { ROUND_OFF_ACCOUNT, normalizeRoundOffPolicy, resolveDocumentRoundOff, validateRoundOffPolicy } from "./round-off.ts";
import { ensureRoundOffAccount } from "./round-off-schema.ts";

type Row = Record<string, unknown>;
const INCOME = "10020";

/** In-memory books for the real posting code (same shape as journal-strict.test.ts) with an income round-off account. */
function books() {
  const codes = [AC.AR, AC.AP, AC.SALES, AC.SALES_RETURNS, AC.VAT_OUTPUT, AC.VAT_INPUT, AC.ROUND_OFF, AC.COGS, AC.INVENTORY, AC.CASH, AC.BANK, AC.PURCHASE_RETURNS, INCOME];
  const accounts = codes.map((code) => ({ id: `a${code}`, code, name: `Account ${code}` }));
  const lines: Row[] = [];
  const settings = [{ id: "company", next_voucher_no: 1 }];
  const sql = {
    async query(text: string, params: unknown[] = []) {
      const q = text.replace(/\s+/g, " ").trim().toLowerCase();
      if (/^(savepoint|release|begin|commit|rollback)/.test(q)) return [];
      if (q.startsWith("select id, code, name from accounts")) return accounts.filter((row) => row.code === String(params[0]));
      if (q.startsWith("select next_voucher_no")) return settings;
      if (q.startsWith("update ") && q.includes("next_voucher_no")) { settings[0].next_voucher_no = Number(params[0]); return []; }
      if (q.startsWith("insert into voucher_lines")) { lines.push({ code: params[3], debit: Number(params[5]), credit: Number(params[6]) }); return []; }
      return [];
    },
  };
  return { sql: sql as unknown as Sql, lines };
}
const balanced = (lines: Row[]) => money(lines.reduce((s, l) => s + Number(l.debit), 0)) === money(lines.reduce((s, l) => s + Number(l.credit), 0));
const on = (lines: Row[], code: string) => lines.filter((l) => l.code === code).map((l) => [Number(l.debit), Number(l.credit)]);

test("Fix 404: the policy keeps a chosen account; old policies stay on 11046; a bad code is refused", () => {
  assert.equal(normalizeRoundOffPolicy("").accountCode, ROUND_OFF_ACCOUNT);
  assert.equal(normalizeRoundOffPolicy(JSON.stringify({ accountCode: "11046" })).accountCode, "11046");
  const income = normalizeRoundOffPolicy(JSON.stringify({ accountCode: INCOME }));
  assert.equal(income.accountCode, INCOME);
  assert.equal(validateRoundOffPolicy(income), "");
  assert.equal(normalizeRoundOffPolicy(JSON.stringify({ accountCode: "x; drop" })).accountCode, ROUND_OFF_ACCOUNT);
  assert.match(validateRoundOffPolicy({ ...income, accountCode: "bad code!" }), /income or expense/);
});

test("Fix 404: a saved document keeps the account it was posted with; a new one takes the policy's", () => {
  const policy = normalizeRoundOffPolicy(JSON.stringify({ master: true, accountCode: INCOME }));
  const kept = resolveDocumentRoundOff({ policy, side: "sales", before: 120.25, request: null,
    existing: { enabled: true, method: "MANUAL", increment: null, amount: -0.25, before: 120.25, final: 120, accountCode: "11046" } });
  assert.equal(kept.accountCode, "11046");
  const fresh = resolveDocumentRoundOff({ policy, side: "sales", before: 120.25, request: { enabled: true, method: "MANUAL", amount: -0.25 }, existing: null });
  assert.equal(fresh.accountCode, INCOME);
  assert.equal(fresh.amount, -0.25);
});

test("Fix 404: invoice round-off on an income account - a gain is a credit, a loss a debit, always balanced", async () => {
  for (const [before, r, side] of [[120.25, -0.25, "debit"], [119.75, 0.25, "credit"]] as const) {
    const { sql, lines } = books();
    const vat = 5.73;
    await postInvoiceJournal(sql, { id: `i${r}`, invoiceNo: "2026/1", invoiceDate: "2026-11-21", subtotal: money(before - vat), discount: 0, vatAmount: vat,
      totalAmount: money(before + r), totalBeforeRoundOff: before, roundOffAmount: r, roundOffAccountCode: INCOME, paymentMethod: "CREDIT" });
    assert.ok(balanced(lines));
    assert.deepEqual(on(lines, INCOME), [side === "debit" ? [0.25, 0] : [0, 0.25]]);
    assert.deepEqual(on(lines, AC.ROUND_OFF), []);
    assert.ok(lines.every((l) => Number(l.debit) >= 0 && Number(l.credit) >= 0), "no negative amounts");
  }
});

test("Fix 404: no account given still posts to 11046 (existing documents and companies)", async () => {
  const { sql, lines } = books();
  await postInvoiceJournal(sql, { id: "i", invoiceNo: "2026/2", invoiceDate: "2026-11-21", subtotal: 114.52, discount: 0, vatAmount: 5.73,
    totalAmount: 120, totalBeforeRoundOff: 120.25, roundOffAmount: -0.25, paymentMethod: "CREDIT" });
  assert.deepEqual(on(lines, AC.ROUND_OFF), [[0.25, 0]]);
});

test("Fix 404: bill, credit note and debit note use the given account both ways", async () => {
  let b = books();
  await postPurchaseJournal(b.sql, { id: "p", purchaseNo: "P1", purchaseDate: "2026-11-21", subtotal: 100, discount: 0, vatAmount: 5, totalAmount: 105.25,
    totalBeforeRoundOff: 105, roundOffAmount: 0.25, roundOffAccountCode: INCOME, paymentMethod: "CREDIT", vatKind: "STANDARD", items: [{ amount: 100 }] });
  assert.ok(balanced(b.lines));
  assert.deepEqual(on(b.lines, INCOME), [[0.25, 0]]);
  b = books();
  await postCreditNoteJournal(b.sql, { id: "c", creditNoteNo: "C1", creditDate: "2026-11-21", amount: 105.25, vatAmount: 5, roundOffAmount: 0.25, roundOffAccountCode: INCOME });
  assert.ok(balanced(b.lines));
  assert.deepEqual(on(b.lines, INCOME), [[0.25, 0]]);
  b = books();
  await postDebitNoteJournal(b.sql, { id: "d", debitNoteNo: "D1", debitDate: "2026-11-21", amount: 104.75, vatAmount: 5, roundOffAmount: -0.25, roundOffAccountCode: INCOME });
  assert.ok(balanced(b.lines));
  assert.deepEqual(on(b.lines, INCOME), [[0.25, 0]]);
});

test("Fix 404: the account check on a real database - income or expense, active; the default is created when missing", async () => {
  const pg = new PGlite();
  await pg.exec(`create table accounts (id text primary key, code text unique, name text, type text, is_system boolean, is_active boolean default true);
    create table invoices (id text); create table purchases (id text); create table credit_notes (id text); create table debit_notes (id text);
    create table settings (id text);
    insert into accounts values ('1','10020','ROUND OFF INCOME','REVENUE',false,true), ('2','1000','CASH','ASSET',false,true), ('3','11999','OLD','EXPENSE',false,false);`);
  const sql = { query: async (text: string, params: unknown[] = []) => (await pg.query(text, params)).rows } as unknown as Sql;
  await ensureRoundOffAccount(sql, true, "10020");
  await assert.rejects(ensureRoundOffAccount(sql, true, "1000"), /not an income or expense account/);
  await assert.rejects(ensureRoundOffAccount(sql, true, "11999"), /not active/);
  await assert.rejects(ensureRoundOffAccount(sql, true, "77777"), /missing/);
  await ensureRoundOffAccount(sql, true);
  const made = (await pg.query<Row>("select type from accounts where code = '11046'")).rows;
  assert.equal(made[0]?.type, "EXPENSE");
  await pg.close();
});
