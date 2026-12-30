// Fix 708: the Sales and Purchase reports read only the columns they show instead of every column (i.*, r.*, p.*, vp.*).
// The check below proves every field the reports map is still selected, so the answers are the same.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ledger = readFileSync("src/lib/server/ledger.ts", "utf8");
const sales = ledger.slice(ledger.indexOf("export const salesReport"), ledger.indexOf("export const purchaseReport"));
const purchases = ledger.slice(ledger.indexOf("export const purchaseReport"), ledger.indexOf("type StmtLine"));

function selected(block, from) {
  const at = block.indexOf(from);
  const sel = block.slice(block.lastIndexOf("select ", at), at);
  return new Set([...sel.matchAll(/(?:\b[a-z]+\.([a-z_]+)(?: as ([a-z_]+))?)/g)].map((m) => m[2] || m[1]));
}

function used(block, start, end) {
  const part = block.slice(block.indexOf(start), block.indexOf(end, block.indexOf(start)));
  return new Set([...part.matchAll(/\br\.([a-z_]+)/g)].map((m) => m[1]));
}

test("no select-star left in the two reports", () => {
  assert.match(sales, /Fix 708/);
  assert.match(purchases, /Fix 708/);
  for (const block of [sales, purchases]) assert.doesNotMatch(block, /select [a-z]+\.\*/);
});

test("every field the Sales report maps is selected", () => {
  const inv = selected(sales, "from invoices i");
  for (const f of used(sales, "const list = invoices.map", "}));")) assert.ok(inv.has(f), "invoices: " + f);
  const rec = selected(sales, "from receipts r");
  for (const f of used(sales, "receipts: receipts.map", "})),")) assert.ok(rec.has(f), "receipts: " + f);
  assert.ok(rec.has("amount"));
});

test("every field the Purchase report maps is selected", () => {
  const bills = selected(purchases, "from purchases p");
  for (const f of used(purchases, "const list = bills.map", "}));")) assert.ok(bills.has(f), "purchases: " + f);
  const pay = selected(purchases, "from vendor_payments vp");
  for (const f of used(purchases, "payments: payments.map", "})),")) assert.ok(pay.has(f), "vendor_payments: " + f);
  assert.ok(pay.has("amount"));
});
