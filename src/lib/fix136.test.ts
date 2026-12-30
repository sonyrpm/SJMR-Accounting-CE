import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyNavFont, clampNavPt, DEFAULT_NAV_FONT, NAV_FONT_KEY, normalizeNavFont, ptToPx, readNavFont, writeNavFont } from "./nav-font.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("menu text sizes stay inside the safe range and the standard size equals the Fix 135 look", () => {
  assert.equal(ptToPx(DEFAULT_NAV_FONT.item), 15);
  assert.equal(ptToPx(DEFAULT_NAV_FONT.group), 16);
  assert.equal(clampNavPt("item", 3), 9);
  assert.equal(clampNavPt("item", 40), 14);
  assert.equal(clampNavPt("group", 9), 10);
  assert.equal(clampNavPt("group", 99), 15);
  assert.equal(clampNavPt("item", "abc"), 11.25);
  assert.equal(clampNavPt("item", 11.3), 11.25);
  assert.deepEqual(normalizeNavFont({ item: 500, group: -1 }), { item: 14, group: 10 });
  assert.deepEqual(normalizeNavFont(null), DEFAULT_NAV_FONT);
});

test("sizes are saved per PC, a damaged value is ignored, the standard size removes the entry", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  writeNavFont(storage, { item: 13, group: 14 });
  assert.deepEqual(readNavFont(storage), { item: 13, group: 14 });
  store.set(NAV_FONT_KEY, "{not json");
  assert.deepEqual(readNavFont(storage), DEFAULT_NAV_FONT);
  writeNavFont(storage, { ...DEFAULT_NAV_FONT });
  assert.equal(store.has(NAV_FONT_KEY), false);
  const vars: Record<string, string> = {};
  applyNavFont({ item: 12, group: 13.5 }, { style: { setProperty: (n, v) => void (vars[n] = v) } });
  assert.deepEqual(vars, { "--nav-item-size": "16px", "--nav-group-size": "18px" });
});

test("the menu reads the sizes and Settings > Display has the two inputs", () => {
  const menu = readFileSync(join(ROOT, "src/components/nav-menu.tsx"), "utf8");
  assert.match(menu, /var\(--nav-item-size, 15px\)/);
  assert.match(menu, /var\(--nav-group-size, 16px\)/);
  assert.match(menu, /applyNavFont\(font, document/);
  const settings = readFileSync(join(ROOT, "src/components/display-settings.tsx"), "utf8");
  assert.match(settings, /<NavFontCard \/>/);
  const card = readFileSync(join(ROOT, "src/components/nav-font-card.tsx"), "utf8");
  assert.match(card, /Menu items and pinned row/);
  assert.match(card, /Group titles/);
});
