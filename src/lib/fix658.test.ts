// Fix 658: a discarded new invoice does not come back (the Place of Supply draft is read once), and a General company is never
// asked for a place of supply, read from the books themselves. Fix 657: the Design preview sample follows the General tax setup.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const store = new Map<string, string>();
(globalThis as unknown as { sessionStorage: Storage }).sessionStorage = {
  getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(), key: () => null, length: 0,
} as Storage;

test("the sales draft is used once, then gone", async () => {
  const { stashSalesDraft, readSalesDraft } = await import("./sales-draft.ts");
  stashSalesDraft({ kind: "invoice", form: { customerId: "c1" }, placeManual: false });
  assert.equal(readSalesDraft("quotation"), null, "another kind does not take it");
  assert.deepEqual(readSalesDraft("invoice")?.form, { customerId: "c1" });
  assert.equal(readSalesDraft("invoice"), null, "a second New invoice starts empty");
});

test("the place of supply check reads the company's own regime", () => {
  const src = readFileSync(new URL("./server/sales.ts", import.meta.url), "utf8");
  assert.match(src, /async function isGeneralBooks\(/);
  assert.match(src, /select tax_regime as r from settings where id = 'company'/);
  assert.equal((src.match(/throw new Error\(INVOICE_PLACE_REQUIRED\)/g) || []).length, 2);
  assert.equal(src.split("!(await isGeneralBooks(sql))) throw new Error(INVOICE_PLACE_REQUIRED)").length - 1, 2);
});

test("the Design preview sample of a General company shows its own tax (none when tax is off)", async () => {
  const { generalSampleDoc } = await import("./general-print.ts");
  const doc = { items: [{ amount: 100, vatRate: 5, vatAmount: 5 }, { amount: 50, vatRate: 5, vatAmount: 2.5 }], subtotal: 150, discount: 0, vatAmount: 7.5, totalAmount: 157.5, vatRatePct: 5 };
  const off = generalSampleDoc({ tax_regime: "GEN", general_tax: JSON.stringify({ taxOn: false }) } as never, doc);
  assert.equal(off.vatAmount, 0); assert.equal(off.totalAmount, 150); assert.equal(off.items[0].vatAmount, 0);
  const on = generalSampleDoc({ tax_regime: "GEN", general_tax: JSON.stringify({ taxOn: true, defaultRatePct: 16, taxName: "VAT" }) } as never, doc);
  assert.equal(on.vatAmount, 24); assert.equal(on.totalAmount, 174); assert.equal(on.vatRatePct, 16);
  assert.equal(generalSampleDoc({ tax_regime: "AE" } as never, doc), doc, "UAE unchanged");
});
