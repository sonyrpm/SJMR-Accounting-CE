import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildTrialBalance } from "./trial-balance.ts";
import { holdSaveNote, provisionalNote, takeSaveNote } from "./uncosted-note.ts";

const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

test("Trial Balance: small books (one sale, one purchase, one receipt, one payment) balance, each account on its own side", () => {
  const tb = buildTrialBalance([
    { code: "1000", name: "Cash & Bank", type: "ASSET", closing: 215 },
    { code: "2000", name: "Receivables", type: "ASSET", closing: 625 },
    { code: "2010", name: "Input VAT", type: "ASSET", closing: 85 },
    { code: "3000", name: "Inventory", type: "ASSET", closing: 1700 },
    { code: "6014", name: "Output VAT", type: "LIABILITY", closing: 125 },
    { code: "10000", name: "Sales", type: "REVENUE", closing: 2500 },
    { code: "12000", name: "Cost of sales", type: "EXPENSE", closing: 0 },
  ]);
  assert.equal(tb.debit, 2625);
  assert.equal(tb.credit, 2625);
  assert.equal(tb.difference, 0);
  assert.equal(tb.balanced, true);
  assert.deepEqual(tb.rows.map((r) => r.code), ["1000", "2000", "2010", "3000", "6014", "10000"], "numeric order, an account with no balance is left out");
  assert.equal(tb.rows.find((r) => r.code === "6014")?.credit, 125);
  assert.equal(tb.rows.find((r) => r.code === "6014")?.debit, 0);
});

test("Trial Balance: an overdrawn bank is on the credit side, a customer credit too, and a difference is shown and never hidden", () => {
  const tb = buildTrialBalance([
    { code: "1000", name: "Bank", type: "ASSET", closing: -50 },
    { code: "2000", name: "Receivables", type: "ASSET", closing: 100 },
    { code: "5000", name: "Payables", type: "LIABILITY", closing: -20 },
    { code: "10000", name: "Sales", type: "REVENUE", closing: 70.5 },
  ]);
  assert.equal(tb.rows.find((r) => r.code === "1000")?.credit, 50);
  assert.equal(tb.rows.find((r) => r.code === "5000")?.debit, 20);
  assert.equal(tb.debit, 120);
  assert.equal(tb.credit, 120.5);
  assert.equal(tb.difference, -0.5);
  assert.equal(tb.balanced, false);
});

test("sale before purchase: the note names the items that had no stock, and says it is corrected automatically", () => {
  assert.equal(provisionalNote(undefined), "");
  assert.equal(provisionalNote([]), "");
  const note = provisionalNote([{ name: "Pump A", qty: 2 }, { name: "Filter B", qty: 1.5 }]);
  assert.match(note, /Pump A \(2\), Filter B \(1\.5\)/);
  assert.match(note, /provisional/);
  assert.match(note, /corrected automatically/);
});

test("a new invoice is shown again on its own page: the provisional note is handed over to it, only for that invoice and only for a short time", () => {
  holdSaveNote("inv-1", "Invoice 2026/1 saved. Note: provisional", 1000);
  assert.equal(takeSaveNote("inv-1", 2000), "Invoice 2026/1 saved. Note: provisional");
  assert.equal(takeSaveNote("inv-2", 2000), "");
  assert.equal(takeSaveNote(undefined, 2000), "");
  assert.equal(takeSaveNote("inv-1", 1000 + 16000), "", "expired");
  holdSaveNote("inv-3", "", 3000);
  assert.equal(takeSaveNote("inv-1", 3500), "", "nothing held when there is no note");
  const form = read("src/components/invoice-form.tsx");
  assert.match(form, /holdSaveNote\(res\.id,/);
  assert.match(form, /takeSaveNote\(initial\?\.id\)/);
});
