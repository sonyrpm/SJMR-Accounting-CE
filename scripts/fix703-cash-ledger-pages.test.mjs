// Fix 703: the Cash / Bank / Loan / Fixed Asset screen reads a single account's movements one page at a time.
// Opening, period totals and closing still cover the whole period; Print and PDF still read the whole period.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import "./test-alias.mjs";
const { money, moneyDecimals, setMoneyDecimals } = await import("../src/lib/money.ts");
const { ledgerSigned, walkLedger } = await import("../src/lib/ledger-page.ts");

const page = readFileSync("src/routes/_authed/cash-assets/$kind.tsx", "utf8");
const ledger = readFileSync("src/lib/server/ledger.ts", "utf8");
const ledgerView = page.slice(page.indexOf("type LedgerLine"), page.indexOf("function Page()"));

test("a single account asks the server for one page; a combined rollup is still read whole", () => {
  assert.match(page, /Fix 703/);
  assert.match(page, /if \(!combinedView\) \{\n\s*const answer = await accountLedger\(\{ data: \{ code: current\?\.code \|\| "", from: fromDate \|\| undefined, to: toDate \|\| undefined, page: ledgerPage \} \}\);/);
  assert.match(page, /return wholeView\(mergeLedgers\(\[own, \.\.\.kids\]\)\);/);
  assert.match(page, /combinedView \? 0 : ledgerPage\]/, "the page is part of the query key");
  assert.match(ledger, /if \(Math\.floor\(Number\(data\.page\) \|\| 0\) > 0\) \{\n\s*const paged = await loadAccountLedgerPage/);
});

test("totals and closing are for the whole period, not the page", () => {
  assert.match(page, /debit: answer\.periodDebit,/);
  assert.match(page, /credit: answer\.periodCredit,/);
  assert.match(page, /closing: answer\.closing,/);
  assert.match(page, /formatCurrency\(ledger\.data\.debit\)/);
  assert.match(page, /formatCurrency\(ledger\.data\.credit\)/);
  assert.doesNotMatch(page, /ledger\.data\.lines\.reduce/);
  assert.match(page, /Brought forward from earlier pages/);
});

test("print and PDF read the whole period as before", () => {
  const fn = page.slice(page.indexOf("async function printAccount"), page.indexOf("function blankAsset"));
  assert.match(fn, /const own = await accountLedger\(\{ data: \{ code: current\.code, from: fromDate \|\| undefined, to: toDate \|\| undefined \} \}\);/);
  assert.match(fn, /data = \{ \.\.\.own, combined: false \};/);
  assert.match(fn, /data\.lines\.reduce\(\(sum, line\) => sum \+ line\.debit, 0\)/);
});

test("period print uses the same cumulative rounding as the page for legacy fractional postings", async () => {
  const print = page.slice(page.indexOf("async function printAccount"), page.indexOf("function blankAsset"));
  const compiled = ts.transpileModule(ledgerView + print + "\nprintAccount(true);", { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const movements = Array.from({ length: 3 }, (_, i) => ({ date: "2026-01-01", no: String(i), narration: "Legacy", debit: 0.004, credit: 0 }));
  const walked = walkLedger("ASSET", 0, movements);
  const own = { from: "2026-01-01", to: "2026-01-01", opening: 0, closing: money(walked.raw),
    account: { type: "ASSET" }, lines: walked.lines };
  let printed = "";
  await vm.runInNewContext(compiled, {
    money, ledgerSigned, ledger: { data: { combined: false, lines: [] }, isFetching: false },
    current: { code: "1000", name: "Bank" }, fromDate: "", toDate: "", today: "2026-01-01",
    kind: "bank", printing: false, periodError: "", settings: {}, setPrinting() {}, setErr: assert.fail,
    accountLedger: async (request) => { assert.ok(!("page" in request.data)); return own; },
    escapeHtml: String, formatCurrency: (v) => v.toFixed(2), printHtml() {},
    // Fix 742: the statement goes through the common report platform; the document it is given holds the same figures
    resolveColumns: () => ["date", "no", "narration", "debit", "credit", "balance"].map((id) => ({ id, label: id, numeric: ["debit", "credit", "balance"].includes(id) })),
    reportDocumentHtml: (doc) => JSON.stringify(doc), exportReportPdf: (_title, html) => { printed = html; },
  });
  assert.equal(walked.lines.at(-1).balance, 0.01);
  const doc = JSON.parse(printed);
  assert.equal(doc.rows.at(-1).balance, 0.01);
  assert.equal(doc.totals.date, "Period total and closing balance");
  assert.equal(doc.totals.balance, 0.01);
});

test("combined ledgers add unrounded openings and movements at each company currency precision", () => {
  assert.match(ledger, /opening: money\(opening\),\s*openingRaw: opening,/);
  const compiled = ts.transpileModule(ledgerView + "\nmergeLedgers(parts);", { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const previous = moneyDecimals();
  try {
    for (const decimals of [0, 2, 3]) {
      setMoneyDecimals(decimals);
      const unit = 10 ** -decimals;
      const parts = ["1000", "1001"].map((code) => ({
        account: { type: "ASSET", code },
        opening: 0,
        openingRaw: unit * 0.4,
        lines: [{ date: "2026-01-01", debit: unit * 0.4, credit: 0, narration: "Legacy" }],
      }));
      const rolled = vm.runInNewContext(compiled, { money, ledgerSigned, parts });
      assert.equal(rolled.opening, unit);
      assert.equal(rolled.lines[0].balance, unit);
      assert.equal(rolled.closing, 2 * unit);
    }
  } finally {
    setMoneyDecimals(previous);
  }
});
