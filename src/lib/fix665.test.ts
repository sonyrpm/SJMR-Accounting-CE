import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Fix 665: print preview bar follows the theme (Close stays readable in dark mode)", () => {
  const css = readFileSync("src/styles.css", "utf8");
  const blocks = css.split(".print-preview-chrome {").slice(1).map((b) => b.split("}")[0]);
  assert.ok(blocks.length >= 2);
  for (const b of blocks) assert.doesNotMatch(b, /background:\s*#f6f1e7/);
  const screen = blocks.filter((b) => /position:\s*sticky/.test(b));
  assert.ok(screen.length >= 1);
  const last = screen[screen.length - 1];
  assert.match(last, /background:\s*var\(--color-surface\)/);
  assert.match(last, /color:\s*var\(--color-fg\)/);
});
