import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  historyButtonLabel,
  historyLoadLabel,
  historyNewPath,
  isSalesHistory,
  parseLoadQuantity,
  partyPrompt,
} from "./price-load.ts";
import { childSearchFlag, isFormOnlyLocation, isHistoryFormLocation, noteChildSurfaceFromLocation, resetChildSurfaceForTests } from "./ui-prefs.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("item history buttons match the document", () => {
  assert.equal(historyButtonLabel("invoice"), "Customer Item History");
  assert.equal(historyButtonLabel("quotation"), "Customer Item History");
  assert.equal(historyButtonLabel("proforma"), "Customer Item History");
  assert.equal(historyButtonLabel("bill"), "Vendor Item History");
  assert.equal(historyButtonLabel("order"), "Vendor Item History");
  assert.equal(isSalesHistory("proforma"), true);
  assert.equal(isSalesHistory("order"), false);
  assert.equal(historyLoadLabel("quotation"), "Load to Quotation");
  assert.equal(historyLoadLabel("proforma"), "Load to Proforma");
  assert.equal(historyLoadLabel("order"), "Load to Purchase Order");
  assert.equal(historyNewPath("quotation"), "/quotations/new");
  assert.equal(historyNewPath("proforma"), "/proformas/new");
  assert.equal(historyNewPath("order"), "/purchase-orders/new");
  assert.equal(historyNewPath("invoice"), "/invoices/new");
  assert.equal(historyNewPath("bill"), "/purchases/new");
  assert.equal(partyPrompt("quotation"), "Select a customer first.");
  assert.equal(partyPrompt("order"), "Select a vendor first.");
  assert.equal(childSearchFlag("1"), "1");
  assert.equal(childSearchFlag("0"), undefined);
});

test("load quantity keeps 3 and 2.5 and rejects empty, zero and negative", () => {
  assert.deepEqual(parseLoadQuantity("1"), { ok: true, value: 1 });
  assert.deepEqual(parseLoadQuantity("3"), { ok: true, value: 3 });
  assert.deepEqual(parseLoadQuantity("2.5"), { ok: true, value: 2.5 });
  assert.equal(parseLoadQuantity("").ok, false);
  assert.equal(parseLoadQuantity("0").ok, false);
  assert.equal(parseLoadQuantity("-1").ok, false);
  assert.equal(parseLoadQuantity("Infinity").ok, false);
  assert.equal(parseLoadQuantity("nope").ok, false);
});

test("a child window stays form-only after the query is dropped, and a main window does not", () => {
  resetChildSurfaceForTests();
  assert.equal(noteChildSurfaceFromLocation(false, ""), false);
  assert.equal(noteChildSurfaceFromLocation(false, "?view=history"), false);
  assert.equal(noteChildSurfaceFromLocation(false, "?child=1"), true);
  assert.equal(noteChildSurfaceFromLocation(false, ""), true);
  resetChildSurfaceForTests();
  assert.equal(noteChildSurfaceFromLocation(true, ""), true);
  assert.equal(noteChildSurfaceFromLocation(false, "/invoices/abc"), true);
  resetChildSurfaceForTests();
  assert.equal(noteChildSurfaceFromLocation(false, ""), false);
});

test("a child window is form-only from the URL or the desktop window role", () => {
  assert.equal(isFormOnlyLocation("/invoices/new", "?child=1", false), true);
  assert.equal(isFormOnlyLocation("/quotations/new", "", true), true);
  assert.equal(isFormOnlyLocation("/reports", "", true), true);
  assert.equal(isFormOnlyLocation("/vendor-payments/new", "", true), true);
  assert.equal(isFormOnlyLocation("/invoices", "?view=history", false), false);
  assert.equal(isHistoryFormLocation("/invoices", "?view=history"), true);
  assert.equal(isFormOnlyLocation("/vendor-payments", "?purchaseId=p1&child=1", false), true);
  assert.equal(isFormOnlyLocation("/invoices/new", "", false), false);
  assert.equal(isFormOnlyLocation("/", "", false), false);
});

test("item history stays on the matching form and history reports stay read-only", () => {
  const invoice = read("src/components/invoice-form.tsx");
  const purchase = read("src/components/purchase-form.tsx");
  const panel = read("src/components/price-memory.tsx");
  const reports = read("src/components/customer-history.tsx");
  const shell = read("src/components/app-shell.tsx");
  assert.match(invoice, /kind === "invoice" \|\| kind === "quotation" \|\| kind === "proforma"/);
  assert.match(invoice, /<PriceMemoryPanel/);
  assert.doesNotMatch(invoice, /Vendor Item History/);
  assert.match(purchase, /kind === "po" \? "order" : "bill"/);
  assert.doesNotMatch(purchase, /Customer Item History/);
  assert.match(panel, /Quantity to load/);
  assert.match(panel, /Replace the items already on this form/);
  assert.doesNotMatch(reports, /Quantity to load/);
  assert.match(shell, /isFormOnlyLocation/);
  assert.match(shell, /You can close this tab/);
  assert.match(read("desktop/electron-main.cjs"), /\/vendor-payments/);
  assert.match(read("desktop/electron-main.cjs"), /\/timesheets/);
});
