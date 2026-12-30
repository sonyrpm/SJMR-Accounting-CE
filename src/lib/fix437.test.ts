import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Fix 437: with page scroll on the side menu stays in place (body is no scroll box, menu is sticky)", () => {
  const css = readFileSync("src/styles.css", "utf8");
  assert.match(css, /html\.sjmr-vscroll body \{\n {2}overflow-y: visible;\n\}/);
  const shell = readFileSync("src/components/app-shell.tsx", "utf8");
  assert.match(shell, /"sjmr-side no-print sticky top-0 hidden h-dvh shrink-0 flex-col self-start bg-ink text-ink-fg md:flex"/);
});
