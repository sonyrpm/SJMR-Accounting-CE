import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { bankReconciliation, dayAccounts, methodWord, runningBalance, totalsByMethod, type BookLine } from "./books-report.ts";
import { booksReportPack } from "./books-report-pack.ts";
import { REPORT_SETS } from "./report-design.ts";
import { reportGroups } from "./report-catalog.ts";
import type { BooksAnswer } from "./server/books-report.ts";

const src = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const line = (date: string, debit: number, credit: number): BookLine => ({ date, entryNo: 1, account: "1001", accountName: "Cash <b>", type: "Manual", narration: "n & <i>x</i>", debit, credit });

test("Fix 759: running balance, totals by method, bank difference", () => {
  const r = runningBalance(100, [line("2026-01-01", 50, 0), line("2026-01-02", 0, 30.1)]);
  assert.deepEqual(r.lines.map((l) => l.balance), [150, 119.9]);
  assert.deepEqual([r.closing, r.debit, r.credit], [119.9, 50, 30.1]);
  const t = totalsByMethod([{ method: "CASH", amount: 10, discount: 0 }, { method: "CASH", amount: 5, discount: 1 }, { method: "CHEQUE", amount: 20, discount: 0 }]);
  assert.deepEqual(t.map((m) => [m.method, m.count, m.amount, m.discount]), [["CHEQUE", 1, 20, 0], ["CASH", 2, 15, 1]]);
  assert.equal(methodWord("BANK_TRANSFER"), "Bank transfer");
  assert.deepEqual(bankReconciliation(100, null), { book: 100, statement: null, difference: null, side: "unknown" });
  assert.equal(bankReconciliation(100, 100.004).side, "match");
  assert.equal(bankReconciliation(100, 90).side, "bank-lower");
  assert.equal(bankReconciliation(100, 90).difference, -10);
});

test("Fix 759: print, PDF and Excel come from the report platform, escaped, with the columns of each report", () => {
  const cash = runningBalance(0, [line("2026-02-01", 10, 0)]);
  const answer: BooksAnswer = { kind: "cashbook", from: "2026-02-01", to: "2026-02-28", cash: { accounts: [{ code: "1001", name: "Cash <b>" }], account: "all", opening: 0, lines: cash.lines, closing: cash.closing, debit: cash.debit, credit: cash.credit } };
  const pack = booksReportPack(answer, "AED", { company_name: "Test Co" });
  assert.equal(pack.title, "Cash and Bank Book");
  assert.match(pack.fullHtml, /Cash &lt;b&gt;/);
  assert.ok(!pack.fullHtml.includes("<i>x</i>"));
  assert.ok(pack.sheets[0]!.headers.includes("Received") && pack.sheets[0]!.headers.includes("Paid") && pack.sheets[0]!.headers.includes("Account"));
  const single = booksReportPack({ ...answer, cash: { ...answer.cash!, account: "1001" } }, "AED", {});
  assert.ok(!single.sheets[0]!.headers.includes("Account"));
  const day: BooksAnswer = { kind: "daybook", from: "2026-02-01", to: "2026-02-28", day: { vouchers: [{ id: "v1", date: "2026-02-10", entryNo: 7, type: "Manual", ref: "", narration: "Rent", debit: 300, credit: 300, accounts: "Dr Rent · Cr Cash" }], lines: [{ voucherId: "v1", code: "1001", name: "Cash", debit: 0, credit: 300, narration: "" }], sourceTypes: ["Manual"], debit: 300, credit: 300 } };
  // Fix 762: without lines one Amount column and the accounts; with lines Debit and Credit per account and no Amount
  const plain = booksReportPack(day, "AED", {}).sheets[0]!.headers;
  assert.ok(plain.includes("Amount") && plain.includes("Account") && !plain.includes("Debit") && !plain.includes("Credit"));
  assert.match(booksReportPack(day, "AED", {}).fullHtml, /Dr Rent · Cr Cash/);
  const lined = booksReportPack(day, "AED", {}, { detail: true }).sheets[0]!.headers;
  assert.ok(lined.includes("Account") && lined.includes("Debit") && lined.includes("Credit") && !lined.includes("Amount"));
  assert.equal(dayAccounts("Bank", 1, "Accounts Receivable", 1), "Dr Bank · Cr Accounts Receivable");
  assert.equal(dayAccounts("Bank", 2, "Sales", 3), "Dr Bank + 1 more · Cr Sales + 2 more");
  const reg: BooksAnswer = { kind: "receipts", from: "2026-03-01", to: "2026-03-31", register: { rows: [{ id: "r1", date: "2026-03-02", no: "RV-1", partyCode: "C1", party: "Alpha", method: "CASH", account: "Cash", chequeNo: "", amount: 600, discount: 0, pdc: "" }], byMethod: [{ method: "CASH", count: 1, amount: 600, discount: 0 }], amount: 600, discount: 0 } };
  assert.equal(booksReportPack(reg, "AED", {}).title, "Receipts Register");
  assert.equal(booksReportPack({ ...reg, kind: "payments" }, "AED", {}).title, "Payments Register");
  const bank: BooksAnswer = { kind: "bankrec", from: "2026-01-01", to: "2026-02-28", bank: { accounts: [], account: "1001", accountName: "Cash", book: 100, recent: cash.lines } };
  const bankPack = booksReportPack(bank, "AED", {}, { statement: 90 });
  assert.match(bankPack.fullHtml, /Difference to explain/);
});

test("Fix 759: design sets, catalog, action and screen are wired", () => {
  for (const k of ["day-book", "cash-book", "receipts-register", "payments-register", "bank-rec"]) assert.ok(REPORT_SETS[k], k);
  const ids = reportGroups({ payroll: false, tax: "vat" }).flatMap((g) => g.reports.map((r) => r.id));
  for (const k of ["day-book", "cash-book", "bank-rec", "receipts-register", "payments-register"]) assert.ok(ids.includes(k), k);
  const action = src("./server/books-report.ts");
  assert.match(action, /name: "books-report\.booksReport"/);
  assert.match(action, /requireModule\(sql, context\.userId, "reports", "view"\)/);
  assert.match(action, /LIVE_VOUCHER_SQL/);
  assert.match(src("../../desktop/server-fns-manifest.mjs"), /"books-report\.booksReport"/);
  assert.match(src("../routes/_authed/reports.tsx"), /<BooksReportPanel/);
});
