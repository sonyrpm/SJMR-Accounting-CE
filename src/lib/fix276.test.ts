// Fix 276: bulk edit of items. The rules are pure (no database): what a row becomes, what is refused, what Undo may put back.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  BULK_MAX_ROWS,
  canUndoRow,
  chunk,
  describeItemSpec,
  newPrice,
  normalizeItemSpec,
  normalizeRowSpec,
  planItems,
  rowToken,
  storedSpecNeedsPin,
  summarizePlan,
  type BulkCtx,
  type BulkItemRow,
} from "./bulk-edit.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

const row = (o: Partial<BulkItemRow> = {}): BulkItemRow => ({ id: "i1", code: "CHM-1", name: "Item", categoryId: "a", categoryName: "A", unitPrice: 18, minStock: 2, active: true, isService: false, hs: "", ...o });
const ctx: BulkCtx = {
  hsLabel: "HS code",
  checkHs: (r, raw) => (r.isService ? { ok: false, reason: "service" } : /^\d{4,10}$/.test(String(raw).replace(/\s+/g, "")) ? { ok: true, code: String(raw).replace(/\s+/g, "") } : { ok: false, reason: "digits" }),
  categories: new Map([["a", { name: "A" }], ["b", { name: "B" }]]),
};

test("prices: set, percent, add; computed prices follow the decimals; below zero is not a price", () => {
  assert.equal(newPrice(18, { mode: "increase", value: 5 }), 18.9);
  assert.equal(newPrice(18, { mode: "decrease", value: 5 }), 17.1);
  assert.equal(newPrice(18, { mode: "add", value: -2.5 }), 15.5);
  assert.equal(newPrice(18, { mode: "set", value: 20.12 }), 20.12);
  assert.equal(newPrice(0.4, { mode: "add", value: -1 }), null);
  assert.equal(newPrice(1, { mode: "increase", value: 33.333 }), 1.33);
});

test("what the screen may send: one field at least; numbers must be numbers; limits", () => {
  const ok = (raw: unknown, hs = true) => normalizeItemSpec(raw, { hsAvailable: hs });
  assert.equal(ok({}).ok, false);
  assert.equal(ok({ hs: "2828 90" }).ok, true);
  assert.equal(ok({ hs: "2828 90" }, false).ok, false, "no item tax code in this company");
  assert.equal(ok({ hs: "  " }).ok, false);
  assert.equal(ok({ categoryId: "" }).ok, false);
  assert.equal(ok({ price: { mode: "increase", value: 0 } }).ok, false);
  assert.equal(ok({ price: { mode: "increase", value: 1001 } }).ok, false);
  assert.equal(ok({ price: { mode: "decrease", value: 100 } }).ok, false);
  assert.equal(ok({ price: { mode: "decrease", value: 99.9 } }).ok, true);
  assert.equal(ok({ price: { mode: "add", value: 0 } }).ok, false);
  assert.equal(ok({ price: { mode: "set", value: -1 } }).ok, false);
  assert.equal(ok({ price: { mode: "set", value: null } }).ok, false, "a missing number is never read as 0");
  assert.equal(ok({ price: { mode: "set", value: "5" } }).ok, false, "text is not a number");
  assert.equal(ok({ minStock: null }).ok, false);
  assert.equal(ok({ minStock: -1 }).ok, false);
  assert.equal(ok({ active: "yes" }).ok, false);
  assert.equal(ok({ active: false }).ok, true);
  assert.equal(normalizeRowSpec({}, { hsAvailable: true }).ok, true, "an empty entry means: leave this item as it is");
  assert.equal(normalizeRowSpec({ price: { mode: "set", value: NaN } }, { hsAvailable: true }).ok, false);
});

test("a row is changed completely or not at all; unchanged values are 'same'; the code and the stock are never in the plan", () => {
  const plans = planItems(
    [row(), row({ id: "i2", isService: true }), row({ id: "i3", hs: "282890", unitPrice: 18.9, categoryId: "b", categoryName: "B", minStock: 3 }), row({ id: "i4", unitPrice: 0.4 })],
    { hs: "2828 90", categoryId: "b", minStock: 3 },
    ctx,
  );
  assert.deepEqual(summarizePlan(plans), { total: 4, change: 2, same: 1, refused: 1 });
  assert.equal(plans[1].status, "refused");
  assert.deepEqual(plans[1].after, {}, "a refused row writes nothing");
  assert.equal(plans[2].status, "same");
  assert.deepEqual(Object.keys(plans[0].after).sort(), ["category_id", "hsn_code", "min_stock"]);
  assert.deepEqual(plans[0].before, { hsn_code: "", category_id: "a", min_stock: 2 });
  for (const p of plans) for (const k of Object.keys(p.after)) assert.ok(["hsn_code", "category_id", "unit_price", "min_stock", "is_active"].includes(k), k);
  const below = planItems([row({ unitPrice: 0.4 })], { price: { mode: "add", value: -1 } }, ctx);
  assert.equal(below[0].status, "refused");
  assert.match(below[0].reason, /below 0/);
  const wrongCategory = planItems([row()], { categoryId: "gone" }, ctx);
  assert.equal(wrongCategory[0].status, "refused");
});

test("each item its own spec: blank means unchanged, a bad entry refuses only that row", () => {
  const specs: Record<string, ReturnType<typeof normalizeRowSpec>> = {
    i1: normalizeRowSpec({ price: { mode: "set", value: 20 } }, { hsAvailable: true }),
    i2: normalizeRowSpec({}, { hsAvailable: true }),
    i3: normalizeRowSpec({ price: { mode: "set", value: NaN } }, { hsAvailable: true }),
  };
  const plans = planItems([row(), row({ id: "i2" }), row({ id: "i3" })], (r) => {
    const s = specs[r.id];
    return s.ok ? s.spec : { error: s.error };
  }, ctx);
  assert.deepEqual(plans.map((p) => p.status), ["change", "same", "refused"]);
  assert.equal(plans[0].after.unit_price, 20);
});

test("Undo puts back only what the bulk edit wrote, and only where nothing was edited since", () => {
  const wrote = { unit_price: 18.9, hsn_code: "282890" };
  assert.equal(canUndoRow(row({ unitPrice: 18.9, hs: "2828 90" }), wrote).ok, true);
  const price = canUndoRow(row({ unitPrice: 19, hs: "282890" }), wrote);
  assert.equal(price.ok, false);
  assert.equal(canUndoRow(row({ unitPrice: 18.9, hs: "111111" }), wrote).ok, false);
  assert.equal(canUndoRow(row({ active: false }), { is_active: true }).ok, false);
  assert.equal(canUndoRow(row({ categoryId: "z" }), { category_id: "b" }).ok, false);
});

test("the Hi-Sec PIN rule: only selling price and status ask for it, in both ways of entering", () => {
  assert.equal(storedSpecNeedsPin({ hs: "2828 90", minStock: 1, categoryId: "a" }), false);
  assert.equal(storedSpecNeedsPin({ price: { mode: "set", value: 1 } }), true);
  assert.equal(storedSpecNeedsPin({ active: false }), true);
  assert.equal(storedSpecNeedsPin({ perRow: true, fields: ["hs", "minStock"] }), false);
  assert.equal(storedSpecNeedsPin({ perRow: true, fields: ["hs", "price"] }), true);
  assert.equal(storedSpecNeedsPin(null), false);
});

test("describe, token, chunk", () => {
  assert.equal(describeItemSpec({ hs: "2828 90", price: { mode: "increase", value: 5 } }, "HS code"), "HS code 2828 90, price +5%");
  assert.equal(describeItemSpec({ perRow: true, fields: ["hs", "price"] }, "HSN / SAC"), "each item its own: HSN / SAC, selling price");
  assert.notEqual(rowToken(row()), rowToken(row({ unitPrice: 18.01 })));
  assert.equal(rowToken(row()), rowToken(row()));
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.equal(BULK_MAX_ROWS, 2000);
});

test("wiring: actions listed for the main PC, table kept in backups, screens use them", () => {
  const manifest = read("desktop/server-fns-manifest.mjs");
  for (const n of ["previewBulkItems", "listBulkRuns"]) assert.match(manifest, new RegExp(`"bulk-edit\\.${n}"`));
  for (const n of ["applyBulkItems", "undoBulkRun"]) assert.match(manifest, new RegExp(`"bulk-edit\\.${n}"`));
  for (const f of ["desktop/feature-schema.mjs", "desktop/books-server.mjs", "src/lib/data-class.ts"]) assert.match(read(f), /"bulk_edit_runs"/, f);
  const server = read("src/lib/server/bulk-edit.ts");
  assert.match(server, /requireModule\(sql, context\.userId, "inventory", "edit"\)/);
  assert.equal((server.match(/requireModule\(sql, context\.userId, "inventory", "edit"\)/g) || []).length, 3, "preview, apply and undo ask for the edit permission (Fix 282: the history is shared with customers and vendors)");
  assert.match(server, /await withTx\(sql, async \(\) => \{/);
  assert.match(server, /requireHiSec/);
  const page = read("src/routes/_authed/inventory.tsx");
  assert.match(page, /selection=\{canBulk \? \{ selected, onChange: setSelected \} : undefined\}/);
  assert.match(page, /<BulkEditItemsDialog/);
  assert.match(page, /<BulkGroupPicker/);
  assert.match(page, /Bulk edit history/);
  assert.match(page, /Status filter/);
  assert.match(read("src/components/master-list.tsx"), /Select every row in this list/);
  assert.match(read("src/components/bulk-edit-items.tsx"), /Enter each item separately/);
  assert.match(read("src/components/bulk-edit-items.tsx"), /Copy to all/);
  assert.match(read("src/components/bulk-edit-items.tsx"), /Copy first row/);
});
