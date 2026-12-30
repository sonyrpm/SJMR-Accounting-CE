// Fix 673: the PAID stamp (replaces the RECEIVED stamp): option rules, date text, place rules, and wiring pins.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { PAID_DEFAULTS, PAID_LIMITS, paidSizeMm, paidStampShown, paidView, parsePaidStamp, placePaidStamp, stampDateText } from "@/lib/paid-stamp";
import { parsePrintOpts } from "@/lib/invoice-theme";

const root = path.resolve(import.meta.dirname, "..", "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

test("Fix 673: options are checked and kept inside their limits", () => {
  assert.deepEqual(parsePaidStamp(undefined), PAID_DEFAULTS);
  assert.deepEqual(parsePaidStamp({ place: "nowhere", sizePct: "x" }), PAID_DEFAULTS);
  const o = parsePaidStamp({ on: true, sizePct: 9999, xMm: 500, yMm: -500, tiltDeg: 99, strengthPct: 1, uneven: false, date: false, arabic: true, place: "bot" });
  assert.equal(o.on, true);
  assert.equal(o.sizePct, PAID_LIMITS.sizeMax);
  assert.equal(o.xMm, PAID_LIMITS.moveMm);
  assert.equal(o.yMm, -PAID_LIMITS.moveMm);
  assert.equal(o.tiltDeg, PAID_LIMITS.tiltMax);
  assert.equal(o.strengthPct, PAID_LIMITS.strengthMin);
  assert.deepEqual([o.uneven, o.date, o.arabic, o.place], [false, false, true, "bot"]);
  assert.equal(parsePaidStamp({ sizePct: 1 }).sizePct, PAID_LIMITS.sizeMin);
  // the print options carry it per layout, and leave it out when nothing is saved
  assert.equal(parsePrintOpts("{}").paidStamp, undefined);
  assert.equal(parsePrintOpts(JSON.stringify({ paidStamp: { on: true, sizePct: 120 } })).paidStamp?.sizePct, 120);
});

test("Fix 673: who sees the stamp: saved choice, old Hide tick, then the company default", () => {
  const old = { paid_stamp_on: null }, fresh = { paid_stamp_on: false };
  assert.equal(paidStampShown({}, old), true, "a company made before this fix keeps its stamp");
  assert.equal(paidStampShown({}, undefined), true);
  assert.equal(paidStampShown({}, fresh), false, "a new company starts hidden");
  assert.equal(paidStampShown({ paidStamp: parsePaidStamp({ on: true }) }, fresh), true);
  assert.equal(paidStampShown({ paidStamp: parsePaidStamp({ on: false }) }, old), false);
  assert.equal(paidStampShown({ hideReceivedStamp: true }, old), false, "the old Hide tick still hides it");
  assert.equal(paidStampShown({ hideReceivedStamp: true, paidStamp: parsePaidStamp({ on: true }) }, old), true, "a new explicit choice wins");
});

test("Fix 673: the date text and the stamp size", () => {
  assert.equal(stampDateText("2026-11-18"), "18 NOV 2026");
  assert.equal(stampDateText("2026-01-03T10:00:00.000Z"), "3 JAN 2026");
  assert.equal(stampDateText(""), "");
  assert.equal(stampDateText("18/11/2026"), "");
  assert.equal(stampDateText("2026-13-01"), "");
  assert.equal(paidSizeMm(100, true, false).w, 42);
  assert.equal(paidSizeMm(50, true, false).w, 21);
  assert.ok(paidSizeMm(100, true, true).h > paidSizeMm(100, true, false).h && paidSizeMm(100, true, false).h > paidSizeMm(100, false, false).h);
  assert.equal(paidView(false, false).lineY, 0);
});

test("Fix 673: the stamp always stays inside the item table", () => {
  const table = { left: 100, top: 100, width: 600, height: 500 };
  const area = { left: 100, top: 130, width: 600, height: 450 };
  const column = { left: 140, top: 130, width: 280, height: 450 };
  const base = { table, area, column, stampW: 120, stampH: 55, tiltDeg: -7, dx: 0, dy: 0, pad: 8, contentBottom: 190 };
  const inside = (p: { x: number; y: number }, w = 120, h = 55) => p.x - w / 2 >= 99 && p.x + w / 2 <= 701 && p.y - h / 2 >= 99 && p.y + h / 2 <= 601;
  const desc = placePaidStamp({ ...base, place: "desc" });
  assert.equal(desc.x, 280, "centre of the description column");
  assert.ok(desc.y > 190 + 16, "under the last item");
  const mid = placePaidStamp({ ...base, place: "mid" });
  assert.equal(mid.x, 400);
  assert.ok(placePaidStamp({ ...base, place: "amt" }).x > mid.x);
  assert.ok(placePaidStamp({ ...base, place: "bot" }).y > desc.y);
  for (const place of ["desc", "mid", "amt", "bot"] as const) {
    for (const [dx, dy] of [[900, 900], [-900, -900], [900, -900], [0, 0]]) assert.ok(inside(placePaidStamp({ ...base, place, dx, dy })), `${place} ${dx} ${dy}`);
  }
  // a full table (no free space) puts the stamp in the middle of the items
  const full = placePaidStamp({ ...base, place: "desc", contentBottom: 575 });
  assert.equal(full.y, 130 + 225);
  // a stamp bigger than the table is centred
  const huge = placePaidStamp({ ...base, place: "desc", stampW: 900, stampH: 700 });
  assert.deepEqual(huge, { x: 400, y: 350 });
});

test("Fix 673: wiring: migration, new-company default, receipt date, both sheets, card", () => {
  assert.match(read("migrations/0140_paid_stamp.sql"), /add column if not exists paid_stamp_on boolean;/);
  assert.doesNotMatch(read("migrations/0140_paid_stamp.sql"), /add column[^;]*default/i, "existing companies read NULL = the stamp keeps showing");
  assert.match(read("src/lib/ensure-auth.ts"), /update settings set paid_stamp_on = false where id = 'company'/);
  assert.match(read("src/lib/books-repair.ts"), /paid_stamp_on boolean/);
  assert.match(read("desktop/feature-schema.mjs"), /paid_stamp_on boolean/);
  assert.match(read("src/lib/server/helpers.ts"), /paid_stamp_on: row\.paid_stamp_on === false/);
  const sales = read("src/lib/server/sales.ts");
  assert.match(sales, /max\(r\.receipt_date\)/);
  assert.match(sales, /not in \('BOUNCED', 'CANCELLED'\)/);
  for (const sheet of ["src/components/print-sheet.tsx", "src/components/print/gst/gst-sheet.tsx"]) {
    const src = read(sheet);
    assert.match(src, /paidStampShown\(/);
    assert.match(src, /<PaidStamp /);
    assert.doesNotMatch(src, /<ReceivedStamp/);
  }
  assert.match(read("src/routes/_authed/invoice-design.tsx"), /<PaidStampCard /);
  assert.doesNotMatch(read("src/routes/_authed/invoice-design.tsx"), /Hide received stamp/);
  assert.doesNotMatch(read("src/components/received-stamp.tsx"), /RECEIVED/);
});
