// Fix 299: the dirham sign showed as an empty box in the invoice / receipt history preview on a phone.
// The preview draws the report in a shadow tree, and @font-face rules do not work there.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("report preview puts the font rules of the report into the page itself, once", () => {
  const src = read("src/components/report-preview.tsx");
  assert.match(src, /@font-face/);
  assert.match(src, /sjmr-report-fonts/);
  assert.match(src, /document\.head\.appendChild\(fontStyle\)/);
  assert.match(src, /attachShadow/);
  const css = read("src/lib/report-export.ts");
  assert.match(css, /@font-face \{ font-family: dirham; src: url\("\/fonts\/dirham\.ttf"\)/);
});

test("the font-face pattern finds the dirham rule in the real report css", () => {
  const css = read("src/lib/report-export.ts");
  const found = css.match(/@font-face\s*\{[^{}]*\}/g) || [];
  assert.ok(found.some(rule => rule.includes("dirham")), "dirham rule found");
});
