import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const sheet = readFileSync(new URL("../components/print-sheet.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");

test("Fix 662: figure headings are marked so they sit on the right edge of their figures", () => {
  assert.match(sheet, /c === "sn" \? undefined : c === "vat" \? "th-vat th-num" : "th-num"/);
  assert.match(css, /\.invoice-a4\.gen-look \.invoice-a4-table th\.th-num \{ text-align: right;/);
});

test("Fix 662: the totals rows use the table font, so every size scales together", () => {
  assert.match(css, /\.inv-totals-row \{ font-size: var\(--inv-fs-table\);/);
  assert.match(css, /\.invoice-extra-body \{ font-size: var\(--inv-fs-table\);/);
});
