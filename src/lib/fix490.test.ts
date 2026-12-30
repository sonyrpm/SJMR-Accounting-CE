import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { clampLedgerPage, LEDGER_PAGE_SIZE, ledgerHideMode, ledgerSigned, walkLedger } from "./ledger-page.ts";
import { money } from "./money.ts";

const read = (file: string) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");

function moves(count: number, kind: "ASSET" | "LIABILITY") {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    debit: kind === "ASSET" ? (i % 5) + 0.1 : (i % 2) * 0.25,
    credit: kind === "ASSET" ? (i % 2) * 0.25 : (i % 5) + 0.1,
  }));
}

test("each ledger page continues the same running balance", () => {
  const lines = moves(250, "ASSET");
  const opening = 10.125;
  const full = walkLedger("ASSET", opening, lines);
  for (const size of [50, 100]) {
    let start = opening;
    const pages = Math.ceil(lines.length / size);
    for (let page = 1; page <= pages; page++) {
      const clamped = clampLedgerPage(lines.length, page, size);
      const slice = lines.slice(clamped.offset, clamped.offset + size);
      const walked = walkLedger("ASSET", start, slice);
      const shown = full.lines.slice(clamped.offset, clamped.offset + size).map((line) => line.balance);
      assert.deepEqual(walked.lines.map((line) => line.balance), shown);
      if (page > 1) assert.equal(money(start), full.lines[clamped.offset - 1]!.balance);
      start = walked.raw;
    }
    assert.equal(money(start), full.lines.at(-1)!.balance);
    assert.equal(full.lines.at(-1)!.balance, money(full.raw));
  }
});

test("a liability grows with credits, and a page past the end stays on the last page", () => {
  const line = { debit: 5, credit: 20 };
  assert.equal(ledgerSigned("LIABILITY", line.debit, line.credit), 15);
  assert.equal(ledgerSigned("ASSET", line.debit, line.credit), -15);
  assert.equal(walkLedger("LIABILITY", 3, [line]).lines[0]!.balance, 18);
  assert.equal(ledgerHideMode({ operating: true, preClose: true }), "operating");
  assert.equal(ledgerHideMode({ preClose: true }), "pre");
  assert.equal(ledgerHideMode({}), "none");
  assert.equal(LEDGER_PAGE_SIZE, 100);
  assert.deepEqual(clampLedgerPage(0, 4, 50), { page: 1, pages: 1, offset: 0 });
  assert.deepEqual(clampLedgerPage(250, 9, 100), { page: 3, pages: 3, offset: 200 });
  assert.deepEqual(clampLedgerPage(150, 2, 500), { page: 2, pages: 2, offset: 100 });
  assert.equal(walkLedger("EXPENSE", 0, []).raw, 0);
});

test("the account screen asks for one page and print asks for the whole ledger", () => {
  const reports = read("src/routes/_authed/reports.tsx");
  const ledgerSrc = read("src/lib/server/ledger.ts");
  const cash = read("src/routes/_authed/cash-assets/$kind.tsx");
  assert.match(reports, /page, pageSize/);
  assert.match(reports, /page: 1, pageSize: LEDGER_PAGE_SIZE/);
  assert.match(reports, /Balance brought forward/);
  assert.match(reports, /ledger\.count > ledger\.lines\.length/);
  const printAt = reports.indexOf("async function ledgerForPrint");
  const packAt = reports.indexOf("async function packForOutput");
  assert.ok(printAt > 0 && packAt > printAt);
  const printFn = reports.slice(printAt, packAt);
  assert.match(printFn, /accountLedger\(/);
  assert.doesNotMatch(printFn, /page:/);
  assert.match(printFn, /ledger\.count <= ledger\.lines\.length/);
  assert.match(ledgerSrc, /Math\.floor\(Number\(data\.page\) \|\| 0\) > 0/);
  assert.match(ledgerSrc, /order by v\.voucher_date, v\.created_at, v\.entry_no, l\.id/);
  assert.match(cash, /accountLedger\(\{[^}]*page: ledgerPage/);
  const cashPrint = cash.slice(cash.indexOf("async function printAccount"), cash.indexOf("function blankAsset"));
  assert.match(cashPrint, /accountLedger\(/);
  assert.doesNotMatch(cashPrint, /page:/);
});
