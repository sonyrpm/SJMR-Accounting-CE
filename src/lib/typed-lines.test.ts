import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { looksLikeStockItem, typedLikeStockItems, typedLineWarning } from "./typed-lines.ts";

const items = [
  { name: "EXAMPLEBRAND A35", code: "PA35" },
  { name: "ANTISCALANT S 888", code: "S888" },
  { name: "Installation", code: "SRV1", is_service: true },
];

test("Typed-line warning: only text that looks like a stock item counts", () => {
  assert.equal(looksLikeStockItem("examplebrand  a35", items), true, "same name, any case and spacing");
  assert.equal(looksLikeStockItem("S888", items), true, "item code");
  assert.equal(looksLikeStockItem("EXAMPLEBRAND A35 - 2 cartons", items), true, "name inside the text");
  assert.equal(looksLikeStockItem("antiscalant", items), true, "part of an item name");
  assert.equal(looksLikeStockItem("Labour for AC repair", items), false, "free service text");
  assert.equal(looksLikeStockItem("Installation", items), false, "service items are ignored");
  assert.equal(looksLikeStockItem("A3", items), false, "short text does not match part of a name");
  assert.equal(looksLikeStockItem("anything", []), false, "no inventory = never warns");
});

test("Typed-line warning: picked lines and empty lines never warn; the message lists the typed lines", () => {
  const lines = [
    { description: "EXAMPLEBRAND A35", itemId: "item1" },
    { description: "examplebrand a35", itemId: "" },
    { description: "Site visit", itemId: null },
    { description: "  ", itemId: "" },
  ];
  const typed = typedLikeStockItems(lines, items);
  assert.deepEqual(typed.map((l) => l.description), ["examplebrand a35"]);
  assert.equal(
    typedLineWarning(typed),
    "These lines were typed and not picked from inventory: examplebrand a35. Stock will not change and no cost will be posted. Save anyway?",
  );
});

test("Typed-line warning: invoice form checks typed lines on tax invoices before the stock warning", () => {
  const src = readFileSync(new URL("../components/invoice-form.tsx", import.meta.url), "utf8");
  const typedAt = src.indexOf('if (kind === "invoice" && !skipTyped)');
  const stockAt = src.indexOf('if (kind === "invoice" && !skipStock)');
  assert.ok(typedAt > 0 && stockAt > typedAt, "typed check comes first");
  assert.match(src, /const save = async \(skipStock = false, skipTyped = false\)/);
  assert.match(src, /setStockWarn\(""\);\s*void save\(true, true\);/, "stock Continue does not re-ask the typed warning");
  assert.match(src, /setTypedWarn\(""\);\s*void save\(false, true\);/, "typed Continue still runs the stock check");
  assert.doesNotMatch(src, /void save\(true\);/);
});
