import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { applyNavRow, clampNavRow, DEFAULT_NAV_ROW, NAV_ROW_KEY, NAV_ROW_LIMITS, readNavRow, writeNavRow } from "./nav-font.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("menu line height stays in the safe range; standard 8 px is the old size and is not stored", () => {
  assert.equal(DEFAULT_NAV_ROW, 8);
  assert.equal(clampNavRow(0), NAV_ROW_LIMITS.min);
  assert.equal(clampNavRow(40), NAV_ROW_LIMITS.max);
  assert.equal(clampNavRow("x"), 8);
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  writeNavRow(storage, 4);
  assert.equal(readNavRow(storage), 4);
  writeNavRow(storage, 8);
  assert.equal(store.has(NAV_ROW_KEY), false);
  const set: Record<string, string> = {};
  applyNavRow(3, { style: { setProperty: (k, v) => void (set[k] = v) } });
  assert.equal(set["--nav-row-pad"], "3px");
});

test("menu lines and group titles use the line height; Settings card has the field and resets it", () => {
  const menu = readFileSync(join(ROOT, "src/components/nav-menu.tsx"), "utf8");
  assert.equal(menu.match(/py-\[var\(--nav-row-pad,8px\)\]/g)?.length, 4);
  assert.ok(!/px-2\.5 py-2 /.test(menu));
  assert.ok(menu.includes("applyNavRow(readNavRow(window.localStorage)"));
  const card = readFileSync(join(ROOT, "src/components/nav-font-card.tsx"), "utf8");
  assert.ok(card.includes("Menu line height"));
  assert.ok(card.includes("saveRow(DEFAULT_NAV_ROW)"));
});
