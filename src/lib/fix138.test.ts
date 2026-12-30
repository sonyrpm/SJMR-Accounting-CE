import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { clampNavWidth, DEFAULT_NAV_WIDTH, NAV_WIDTH_KEY, NAV_WIDTH_LIMITS, pinnedFontPx, readNavWidth, writeNavWidth } from "./nav-font.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("menu width stays inside the safe range, the standard width is the old 256 px", () => {
  assert.equal(DEFAULT_NAV_WIDTH, 256);
  assert.equal(clampNavWidth(100), NAV_WIDTH_LIMITS.min);
  assert.equal(clampNavWidth(900), NAV_WIDTH_LIMITS.max);
  assert.equal(clampNavWidth("abc"), 256);
  assert.equal(clampNavWidth(301.4), 301);
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  writeNavWidth(storage, 300);
  assert.equal(readNavWidth(storage), 300);
  writeNavWidth(storage, 256);
  assert.equal(store.has(NAV_WIDTH_KEY), false);
  store.set(NAV_WIDTH_KEY, "junk");
  assert.equal(readNavWidth(storage), 256);
});

test("pinned names: short ones keep the menu font, long ones shrink to fit two per row, never below 9 px, wider menu = bigger", () => {
  assert.equal(pinnedFontPx("Receipts", 15, 256), 15);
  assert.equal(pinnedFontPx("Customers", 15, 256), 15);
  const long = pinnedFontPx("Purchase Bills", 15, 256);
  assert.ok(long < 15 && long >= 9);
  assert.ok(pinnedFontPx("Purchase Bills", 15, 320) > long);
  assert.equal(pinnedFontPx("A very long screen name that cannot fit anywhere", 15, 224), 9);
  // the size depends on the name, the font and the width only
  assert.equal(pinnedFontPx("Purchase Bills", 15, 256), pinnedFontPx("Purchase Bills", 15, 256));
});

test("wiring: fixed width, scroll bar space kept, two buttons per row, Settings field", () => {
  const shell = readFileSync(join(ROOT, "src/components/app-shell.tsx"), "utf8");
  assert.match(shell, /width: "var\(--nav-width, 256px\)", minWidth: "var\(--nav-width, 256px\)", maxWidth: "var\(--nav-width, 256px\)"/);
  const menu = readFileSync(join(ROOT, "src/components/nav-menu.tsx"), "utf8");
  assert.match(menu, /\[scrollbar-gutter:stable\]/);
  assert.match(menu, /grid grid-cols-2/);
  assert.match(menu, /pinnedFontPx\(item\.name, look\.itemPx, look\.width\)/);
  const card = readFileSync(join(ROOT, "src/components/nav-font-card.tsx"), "utf8");
  assert.match(card, /Side menu width \(px\)/);
});
