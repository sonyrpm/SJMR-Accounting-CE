import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const design = readFileSync("src/routes/_authed/invoice-design.tsx", "utf8");
const css = readFileSync("src/styles.css", "utf8");

test("Fix 435: Invoice Design opens with the one-page sample and keeps its preview in view", () => {
  assert.match(design, /useState<"short" \| "long">\("short"\)/);
  assert.match(design, /xl:sticky xl:top-2/);
  assert.match(css, /html \.sjmr-main:has\(\.invoice-design-page\) \{\n {2}overflow: visible !important;\n {2}overflow-x: clip !important;/);
  assert.match(css, /html\.sjmr-vscroll body:has\(\.invoice-design-page\) \{\n {2}overflow: visible !important;/);
});
