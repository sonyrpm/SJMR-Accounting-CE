// Fix 935: which bank line is which entry, the figures of a month, and reading the files of different banks.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { bankDays, bankDoneMessage, bankDoneOf, matchBank, newLines, reconFigures, ruleText, sameCheque, type BankEntry, type BankLine } from "@/lib/bank-recon";
import { csvRows, findColumns, findHeading, isDayFirst, readAmount, readDate, readStatement } from "@/lib/bank-statement-file";
import { defaultsForRole, hasPerm, stringifyPermissions } from "@/lib/permissions";
import { clearPlan } from "@/lib/data-class";

const read = (f: string) => fs.readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
const L = (id: string, date: string, amount: number, text = "", extra: Partial<BankLine> = {}): BankLine => ({ id, date, amount, text, chequeNo: "", groupId: "", refused: [], ...extra });
const E = (id: string, date: string, amount: number, party = "", chequeNo = ""): BankEntry => ({ id, voucherId: id, date, amount, party, chequeNo, no: id, details: "", groupId: "", old: false });
const show = (m: ReturnType<typeof matchBank>) => Object.fromEntries([...m].map(([k, v]) => [k, `${v.result}:${v.entryId}`]));

test("cheque number and amount agree, whatever the dates", () => {
  assert.equal(sameCheque({ text: "INWARD CLEARING CHQ 451", chequeNo: "" }, { chequeNo: "000451" }), true);
  assert.equal(sameCheque({ text: "PAID 1,451.00", chequeNo: "" }, { chequeNo: "451" }), false, "part of an amount is no cheque number");
  assert.deepEqual(show(matchBank([L("l1", "2026-03-20", -100, "CHQ 000451")], [E("a", "2026-01-02", -100, "", "451"), E("b", "2026-03-20", -100, "", "452")], 5)), { l1: "same:a" });
  assert.deepEqual(show(matchBank([L("l1", "2026-03-20", -100, "", { chequeNo: "451" })], [E("b", "2026-03-20", -100, "", "452")], 5)), {}, "another cheque is never proposed");
});

test("near dates: same; two candidates: the name decides, else maybe; far apart: maybe; very far: nothing", () => {
  assert.deepEqual(show(matchBank([L("l", "2026-03-10", 50)], [E("a", "2026-03-05", 50)], 5)), { l: "same:a" });
  assert.deepEqual(show(matchBank([L("l", "2026-03-10", 50)], [E("a", "2026-03-04", 50)], 5)), { l: "maybe:a" });
  assert.deepEqual(show(matchBank([L("l", "2026-03-10", 50)], [E("a", "2025-12-01", 50)], 5)), {});
  assert.deepEqual(show(matchBank([L("l", "2026-03-10", 50)], [E("a", "2026-03-10", -50)], 5)), {}, "money in is not money out");
  const two = [E("a", "2026-03-09", 50, "Al Noor Trading"), E("b", "2026-03-11", 50, "Cedar Hotel")];
  assert.deepEqual(show(matchBank([L("l", "2026-03-10", 50, "TRF CEDAR HOTEL")], two, 5)), { l: "same:b" });
  assert.equal(show(matchBank([L("l", "2026-03-10", 50, "TRANSFER")], two, 5)).l.startsWith("maybe"), true);
  // two equal lines for one entry: one only, and it is not sure
  assert.deepEqual(Object.values(show(matchBank([L("l", "2026-03-10", 50), L("m", "2026-03-10", 50)], [E("a", "2026-03-10", 50)], 5))), ["maybe:a"]);
  assert.deepEqual(show(matchBank([L("l", "2026-03-10", 50, "", { refused: ["a"] })], [E("a", "2026-03-10", 50)], 5)), {}, "a refused entry does not come back");
});

test("the statement of a month: open cheques and deposits explain the difference; an older difference is named", () => {
  const open = [{ amount: -4200 }, { amount: 1000 }];
  assert.deepEqual(reconFigures({ book: 48027.5, closing: 51227.5, start: 42500, ticked: 8727.5, open }), { book: 48027.5, notPresented: 4200, notCredited: 1000, older: 0, should: 51227.5, closing: 51227.5, difference: 0 });
  assert.equal(reconFigures({ book: 48027.5, closing: 51300, start: 42572.5, ticked: 8727.5, open }).older, 72.5);
});

test("overlapping files, remembered words, days and the PIN message", () => {
  const a = { date: "2026-03-01", amount: -5, text: "Fee  x" };
  assert.equal(newLines([a, a, a], [{ ...a, text: "fee x" }]).length, 2, "a line that is really there twice stays");
  assert.equal(ruleText("Monthly charge 28/11/2026 REF 8812"), ruleText("MONTHLY CHARGE 28/12/2026 ref 9001"));
  assert.deepEqual([null, "", 0, 5, 31, 1.5].map(bankDays), [5, 5, 0, 5, 5, 5]);
  const d = { voucherId: "v1", end: "2026-10-31", account: "Main: bank {1}" };
  assert.deepEqual(bankDoneOf(new Error(bankDoneMessage(d))), { ...d, text: "This entry is in the bank reconciliation of Main: bank {1}, finished up to 31/10/2026." });
  assert.equal(bankDoneOf(new Error("x")), null);
});

test("dates and amounts as banks write them", () => {
  for (const [raw, first, want] of [["25/11/2026", true, "2026-11-25"], ["03/11/26", true, "2026-11-03"], ["11/03/2026", false, "2026-11-03"], ["25-Nov-2026", true, "2026-11-25"], ["5 November 2026", true, "2026-11-05"], ["2026-11-25T00:00:00", true, "2026-11-25"], ["46351", true, "2026-11-25"], ["31/02/2026", true, ""], ["Total", true, ""]] as const) assert.equal(readDate(raw, first), want, raw);
  assert.equal(isDayFirst(["03/11/2026", "25/11/2026"]), true); assert.equal(isDayFirst(["11/03/2026", "11/25/2026"]), false);
  for (const [raw, want] of [["1,234.50", 1234.5], ["(52.50)", -52.5], ["52.50 Dr", -52.5], ["52.50 CR", 52.5], ["-7", -7], ["AED 10.00", 10], ["1.234,50", 1234.5], ["1,234", 1234], ["", null], ["-", null]] as const) assert.equal(readAmount(raw), want, raw);
});

test("four kinds of bank files", () => {
  // a letter head above the table, separate columns, totals below
  let rows = csvRows('My Company LLC\nAccount,0123456789\n\nTxn Date,Value Date,Description,Cheque No,Debit,Credit,Balance\n03/11/2026,03/11/2026,"TRF, AL NOOR",,,"5,250.00","47,750.00"\n05/11/2026,05/11/2026,CLEARING,000451,"3,150.00",,"44,600.00"\nTotal,,,,3150,5250,\n');
  let head = findHeading(rows), got = readStatement(rows, head, findColumns(rows[head]));
  assert.equal(head, 3);
  assert.deepEqual(got.lines, [{ date: "2026-11-03", text: "TRF, AL NOOR", chequeNo: "", amount: 5250, balance: 47750 }, { date: "2026-11-05", text: "CLEARING", chequeNo: "000451", amount: -3150, balance: 44600 }]);
  assert.deepEqual([got.closing, got.first, got.last, got.problems.length], [44600, "2026-11-03", "2026-11-05", 0]);
  // newest first, one column with Dr / Cr beside it, semicolons
  rows = csvRows("Date;Narration;Amount;Dr/Cr;Balance\n28/11/2026;CHARGE;52,50;DR;947,50\n25/11/2026;DEPOSIT;1.000,00;CR;1.000,00\n");
  head = findHeading(rows); got = readStatement(rows, head, findColumns(rows[head]));
  assert.deepEqual(got.lines.map((l) => [l.date, l.amount]), [["2026-11-25", 1000], ["2026-11-28", -52.5]]); assert.equal(got.closing, 947.5);
  // one column without any sign: the running balance tells
  rows = csvRows("Date,Details,Amount,Balance\n01/11/2026,OPENING,,100\n02/11/2026,IN,50,150\n03/11/2026,OUT,20,130\n");
  head = findHeading(rows); got = readStatement(rows, head, findColumns(rows[head]));
  assert.deepEqual(got.lines.map((l) => l.amount), [50, -20]);
  // a row that cannot be read is named, not dropped silently
  rows = csvRows("Date,Details,Amount\n02/11/2026,IN,50\n99/99/2026,OUT,20\n03/11/2026,NOTHING,\n");
  head = findHeading(rows); got = readStatement(rows, head, findColumns(rows[head]));
  assert.deepEqual(got.problems.map((p) => p.row), [3, 4]);
  assert.equal(findHeading(csvRows("a,b,c\n1,2,3")), -1);
});

test("rights, clearing and wiring", () => {
  assert.deepEqual(["ADMIN", "ACCOUNTANT", "SALES", "VIEWER"].map((r) => hasPerm(stringifyPermissions(defaultsForRole(r)), "bankRecon", "view", r)), [true, true, false, false]);
  const plan = clearPlan(["bank_recons", "bank_lines", "bank_ticks", "bank_rules"]);
  assert.deepEqual([plan.unknown, plan.keep.includes("bank_rules"), plan.deleteOrder.length], [[], true, 3]);
  assert.match(read("src/lib/journal.ts"), /await guardFinishedBankEntry\(sql, voucherId\)/);
  assert.match(read("src/lib/server/expense-entry.ts"), /await guardFinishedBankEntry\(sql, id\)/);
  assert.match(read("src/lib/local-fn.ts"), /saveQueue\.nested\(\(\) => allowBankChange/);
  const migration = read("migrations/0167_bank_reconciliation.sql"), feature = read("desktop/feature-schema.mjs");
  for (const t of ["bank_recons", "bank_lines", "bank_ticks", "bank_rules"]) for (const text of [migration, feature]) assert.ok(text.includes(`create table if not exists ${t} (`), t);
});
