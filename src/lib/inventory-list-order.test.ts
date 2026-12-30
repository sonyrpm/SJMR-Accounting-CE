import assert from "node:assert/strict";
import test from "node:test";
import { compareInventoryDefault, itemHasStock } from "./inventory-list-order.ts";

test("default inventory order puts stock on hand first, highest quantity first", () => {
  const rows = [
    { id: "z", name: "Zebra", stock_qty: 2, item_kind: "INVENTORY" },
    { id: "s", name: "Service", stock_qty: 99, item_kind: "SERVICE" },
    { id: "a", name: "Apple", stock_qty: 10, item_kind: "INVENTORY" },
    { id: "e", name: "Empty", stock_qty: 0, item_kind: "INVENTORY" },
    { id: "n", name: "Nuts", stock_qty: 10, item_kind: "INVENTORY" },
    { id: "x", name: "Expense", stock_qty: 4, item_kind: "EXPENSE" },
  ];
  const names = [...rows].sort(compareInventoryDefault).map((row) => row.name);
  assert.deepEqual(names, ["Apple", "Nuts", "Zebra", "Empty", "Expense", "Service"]);
  assert.equal(itemHasStock(rows[2]), true);
  assert.equal(itemHasStock(rows[1]), false);
  assert.equal(itemHasStock(rows[3]), false);
});
