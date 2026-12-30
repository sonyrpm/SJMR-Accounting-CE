import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { defaultUnpaidPrefs, sanitizeUnpaid } from "./dashboard-layout.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("the due tables shrink to their rows by default and the choice is kept", () => {
  assert.equal(defaultUnpaidPrefs().shrink, true);
  assert.equal(sanitizeUnpaid({}).shrink, true, "an older saved layout without the field shrinks");
  assert.equal(sanitizeUnpaid({ shrink: false }).shrink, false);
  assert.equal(sanitizeUnpaid({ shrink: "no" }).shrink, true, "only a real false turns it off");
});

test("rows keep one normal height: the table body is no longer stretched", () => {
  const src = read("src/components/unpaid-dashboard.tsx");
  assert.ok(!/<tbody style=\{\{ height/.test(src), "no fixed tbody height (it stretched 4 rows over 8 rows of space)");
  assert.match(src, /height: `\$\{ROW_PX\}px`/);
  assert.match(src, /minHeight: prefs\.shrink \? undefined/, "room is kept only when shrink is off");
  assert.match(src, /prefs\.shrink \? "" : "h-full"/, "the card is not stretched when shrink is on");
  assert.match(src, /checked=\{draft\.shrink\}/, "the on / off switch is in the table settings");
  assert.ok((src.match(/align-middle/g) || []).length >= 7, "every cell is centred on the same line");
});

test("a note fills its card, then scrolls", () => {
  const src = read("src/routes/_authed/index.tsx");
  assert.match(src, /flex h-full flex-col/);
  assert.match(src, /w-full flex-1 resize-none overflow-y-auto/);
  assert.match(src, /minHeight: `calc\(\$\{opts\.lines\} \* 1\.5em\)`/);
});
