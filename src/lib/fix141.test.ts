import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { statementDetail } from "./party-statement.ts";
import { DEFAULT_STATEMENT_COLUMNS, moveStatementColumn, normalizeStatementColumns, readStatementColumns, STATEMENT_COLUMNS_KEY, toggleStatementColumn, writeStatementColumns } from "./statement-columns.ts";
import { statementDocumentHtml } from "./statement-layout.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("the QuickBooks transaction mark is not shown under a statement row, a real narration is (Fix 141)", () => {
  assert.equal(statementDetail("QuickBooks D44F-1783325576"), "");
  assert.equal(statementDetail("  QuickBooks D45B-1783325736 "), "");
  assert.equal(statementDetail("Cash received for April"), "Cash received for April");
  assert.equal(statementDetail("QuickBooks payment for invoice 2026/2034"), "QuickBooks payment for invoice 2026/2034");
  assert.equal(statementDetail(null), "");
});

test("the customer and vendor statement use it", () => {
  const ledger = readFileSync(join(ROOT, "src/lib/server/ledger.ts"), "utf8");
  assert.match(ledger, /detail: statementDetail\(r\.narration\)/);
});

test("statement columns: standard set, unknown and repeated ids dropped, show / hide, move, kept per PC (Fix 141)", () => {
  assert.deepEqual(DEFAULT_STATEMENT_COLUMNS, ["date", "type", "no", "debit", "credit", "balance"]);
  assert.deepEqual(normalizeStatementColumns(["balance", "x", "date", "balance"]), ["balance", "date"]);
  assert.deepEqual(normalizeStatementColumns([]), DEFAULT_STATEMENT_COLUMNS);
  assert.deepEqual(normalizeStatementColumns("junk"), DEFAULT_STATEMENT_COLUMNS);
  assert.deepEqual(toggleStatementColumn(DEFAULT_STATEMENT_COLUMNS, "narration"), ["date", "type", "narration", "no", "debit", "credit", "balance"]);
  assert.deepEqual(toggleStatementColumn(["date", "balance"], "date"), ["balance"]);
  assert.deepEqual(toggleStatementColumn(["balance"], "balance"), ["balance"]); // the last column stays
  assert.deepEqual(moveStatementColumn(["date", "type", "balance"], "balance", -1), ["date", "balance", "type"]);
  assert.deepEqual(moveStatementColumn(["date", "type"], "date", -1), ["date", "type"]);
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  writeStatementColumns(storage, ["date", "no", "balance"]);
  assert.deepEqual(readStatementColumns(storage), ["date", "no", "balance"]);
  writeStatementColumns(storage, [...DEFAULT_STATEMENT_COLUMNS]);
  assert.equal(store.has(STATEMENT_COLUMNS_KEY), false);
  store.set(STATEMENT_COLUMNS_KEY, "{bad");
  assert.deepEqual(readStatementColumns(storage), DEFAULT_STATEMENT_COLUMNS);
});

test("print and PDF: Type is the kind only, narration is its own column, chosen columns and order are used (Fix 141)", () => {
  const base = {
    title: "Customer statement",
    company: { company_name: "Acme", currency: "AED" },
    party: { code: "C1", name: "North" },
    from: "2026-01-01",
    to: "2026-12-31",
    opening: 0,
    closing: 100,
    lines: [
      { date: "2026-04-01", kind: "Invoice", no: "2026/1", debit: 100, credit: 0, balance: 100, detail: "" },
      { date: "2026-04-02", kind: "Journal", no: "9167", debit: 0, credit: 0, balance: 100, detail: "Cash received" },
    ],
  };
  const standard = statementDocumentHtml(base);
  assert.equal(standard.includes("Cash received"), false); // narration column is off by default
  assert.equal(standard.includes("Journal — "), false);
  assert.match(standard, /<th class="">Type<\/th>/);
  const custom = statementDocumentHtml({ ...base, columns: ["no", "narration", "type", "balance"] });
  assert.equal(custom.includes("Cash received"), true);
  assert.ok(custom.indexOf("Document No.") < custom.indexOf("Narration") && custom.indexOf("Narration") < custom.indexOf(">Type<"));
  assert.equal(custom.includes(">Debit<"), false);
  assert.equal(custom.includes(">Date<"), false);
});

test("wiring: statement screen and exports read the chosen columns (Fix 141)", () => {
  const panel = readFileSync(join(ROOT, "src/components/statement-panel.tsx"), "utf8");
  assert.match(panel, /summary className="cursor-pointer select-none text-muted">Columns/);
  assert.match(panel, /storedStatementChoice\(window\.localStorage\)/);
  const reports = readFileSync(join(ROOT, "src/routes/_authed/reports.tsx"), "utf8");
  assert.match(reports, /storedStatementChoice\(typeof window === "undefined" \? null : window\.localStorage\)/);
  assert.match(reports, /headers: resolved\.map\(\(c\) => c\.label\)/);
});
