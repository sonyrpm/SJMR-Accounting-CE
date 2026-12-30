import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { extraKeys, extraParts, extraPlainText, normalizeExtra } from "./extra-lines.ts";
import { gstRowMm } from "./gst-layouts.ts";
import { itemLineWeight } from "./print-paginate.ts";

test("Fix 233: Extra keeps its lines; a leading new line (Ctrl+Enter before typing) means under the item", () => {
  assert.equal(normalizeExtra("  FREE  "), "FREE");
  assert.equal(normalizeExtra("Batch 12\r\nExp 2027  \n\n"), "Batch 12\nExp 2027");
  assert.equal(normalizeExtra("\nBatch 12\nExp 2027"), "\nBatch 12\nExp 2027");
  assert.equal(normalizeExtra("  \n\n  Batch 12"), "\nBatch 12");
  assert.equal(normalizeExtra("\n  \n"), "");
  assert.equal(normalizeExtra(null), "");
  assert.deepEqual(extraParts("\nBatch 12\nExp 2027"), { below: true, text: "Batch 12\nExp 2027", lines: ["Batch 12", "Exp 2027"] });
  assert.deepEqual(extraParts("FREE"), { below: false, text: "FREE", lines: ["FREE"] });
  assert.equal(extraPlainText("EXAMPLEBRAND A35", "FREE"), "EXAMPLEBRAND A35 (FREE)");
  assert.equal(extraPlainText("EXAMPLEBRAND A35", "\nBatch 12\nExp 2027"), "EXAMPLEBRAND A35 - Batch 12, Exp 2027");
});

test("Fix 233: one-line extra keeps the old page heights; lines under the item add rows", () => {
  assert.equal(itemLineWeight({ description: "A", extraDesc: "FREE" }, true, 10), 1);
  assert.equal(itemLineWeight({ description: "A", extraDesc: "FREE" }, false), 2);
  assert.equal(itemLineWeight({ description: "A", extraDesc: "\nFREE" }, true, 10), 2, "under the item = its own line");
  assert.equal(itemLineWeight({ description: "A", extraDesc: "\nBatch 12\nExp 2027" }, true, 10), 3);
  assert.equal(itemLineWeight({ description: "A", extraDesc: "Batch 12\nExp 2027" }, true, 10), 2, "brackets + one more line");
  assert.equal(itemLineWeight({ description: "A", extraDesc: "\nBatch 12\nExp 2027" }, false), 3);
});

test("Fix 233: save keeps the lines, print draws them, the Extra box takes Ctrl+Enter", () => {
  const helpers = readFileSync(new URL("./server/helpers.ts", import.meta.url), "utf8");
  assert.match(helpers, /extraDesc: normalizeExtra\(i\.extraDesc\) \|\| null/);
  const sheet = readFileSync(new URL("../components/print-sheet.tsx", import.meta.url), "utf8");
  assert.match(sheet, /if \(isNewCw\(layout\)\) return <LineDesc it=\{it\} itemClass="newcw-item" \/>;/);
  assert.match(sheet, /className="line-extra-below"/);
  assert.doesNotMatch(sheet, /printDescription/);
  const box = readFileSync(new URL("../components/extra-box.tsx", import.meta.url), "utf8");
  assert.match(box, /onKeyDown=\{extraKeyDown\}/);
  assert.match(box, /if \(!\(e\.ctrlKey \|\| e\.metaKey\) && !extraKeys\(\)\.touch\) return;/);
  assert.equal(extraKeys().key, "Ctrl+Enter");
  // Fix 943: sales documents, purchase bills and purchase orders use the same box in every layout of the form
  assert.equal((readFileSync(new URL("../components/invoice-form.tsx", import.meta.url), "utf8").match(/<ExtraBox /g) || []).length, 1);
  assert.equal((readFileSync(new URL("../components/purchase-form.tsx", import.meta.url), "utf8").match(/<ExtraBox /g) || []).length, 3);
});

test("Fix 943: India GST layouts leave room for every typed line of the extra text", () => {
  const height = (extraDesc: string) => gstRowMm({ description: "Item", extraDesc }, 9, 40);
  assert.equal(height("one two three"), height("one"), "one line, as before");
  assert.ok(Math.abs(height("a\nb\nc") - height("a") - 2 * (height("a") - height(""))) < 1e-9);
});
