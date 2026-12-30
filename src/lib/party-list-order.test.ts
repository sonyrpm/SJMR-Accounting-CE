import assert from "node:assert/strict";
import test from "node:test";
import { compareBalanceHigh } from "./party-list-order.ts";

test("customers and suppliers open with the highest balance first", () => {
  const rows = [
    { id: "c", name: "Cedars", balance: 10 },
    { id: "a", name: "Al Noor", balance: 500 },
    { id: "b", name: "Bayan", balance: 500 },
    { id: "z", name: "Zero", balance: 0 },
    { id: "m", name: "Minus", balance: -40 },
  ];
  assert.deepEqual([...rows].sort(compareBalanceHigh).map((row) => row.name), ["Al Noor", "Bayan", "Cedars", "Zero", "Minus"]);
});
