import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  LAYOUT_FILE_KIND,
  layoutFileName,
  layoutFileText,
  parseLayoutProfiles,
  readLayoutFile,
  stringifyLayoutProfiles,
  switchLayoutProfile,
} from "./invoice-layout-profiles.ts";

const tally = {
  invoice_text_size: "md",
  invoice_print_opts: JSON.stringify({ itemFontPt: 11, headerWidths: { desc: 40 } }),
  invoice_header_override: false,
  stamp_offset_pt: 10,
};
const cw = {
  invoice_text_size: "sm",
  invoice_print_opts: JSON.stringify({ itemFontPt: 9, headerWidths: { desc: 34 }, showTime: true }),
  invoice_header_override: true,
  stamp_offset_pt: -20,
};

test("each layout keeps its own settings when switching back and forth", () => {
  // first visit to Trade starts from the Standard values
  let r = switchLayoutProfile({}, "tally", tally, "newcw");
  assert.equal(r.fresh, true);
  assert.deepEqual(r.load, tally);
  // user changes Trade, then goes back to Standard: Standard's own values come back
  r = switchLayoutProfile(r.profiles, "newcw", cw, "tally");
  assert.equal(r.fresh, false);
  assert.deepEqual(r.load, tally);
  // and Trade still has its own values
  r = switchLayoutProfile(r.profiles, "tally", tally, "newcw");
  assert.deepEqual(r.load, cw);
  assert.deepEqual(r.profiles.tally, tally);
  assert.deepEqual(r.profiles.newcw, cw);
});

test("stored profiles survive a save/load round trip; junk and unknown layouts are dropped", () => {
  const text = stringifyLayoutProfiles({ tally: tally, newcw: cw });
  assert.deepEqual(parseLayoutProfiles(text), { tally, newcw: cw });
  assert.deepEqual(parseLayoutProfiles(""), {});
  assert.deepEqual(parseLayoutProfiles("not json"), {});
  assert.deepEqual(parseLayoutProfiles(JSON.stringify({ nope: tally, tally: { company_name: "X", invoice_lang: "ar" } })), { tally: { invoice_lang: "ar" } });
});

test("company data is never part of a layout profile", () => {
  const r = switchLayoutProfile({}, "tally", { ...tally, company_name: "A", stamp_url: "data:x", bank_details: "IBAN", currency_symbol: "/x.svg" }, "zoho");
  for (const key of ["company_name", "stamp_url", "bank_details", "currency_symbol"]) {
    assert.equal(key in (r.profiles.tally || {}), false, key);
  }
});

test("a layout file exports one layout and loads back; other files are refused", () => {
  assert.equal(layoutFileName("newcw"), "Trade.json");
  assert.equal(layoutFileName("tally"), "Standard.json");
  assert.equal(layoutFileName("zoho"), "Corporate.json");
  const text = layoutFileText("newcw", cw, "2026-10-10T00:00:00.000Z");
  assert.equal(JSON.parse(text).kind, LAYOUT_FILE_KIND);
  assert.deepEqual(readLayoutFile(text), { layout: "newcw", profile: cw });
  assert.throws(() => readLayoutFile("{}"), /not an SJMR layout file/);
  assert.throws(() => readLayoutFile("hello"), /not an SJMR layout file/);
  assert.throws(() => readLayoutFile(JSON.stringify({ kind: LAYOUT_FILE_KIND, layout: "nope", settings: cw })), /does not have/);
});

test("the design page loads, switches and saves per-layout profiles", () => {
  const page = readFileSync(new URL("../routes/_authed/invoice-design.tsx", import.meta.url), "utf8");
  assert.match(page, /onClick=\{\(\) => chooseLayout\(opt\.id\)\}/);
  assert.doesNotMatch(page, /onClick=\{\(\) => setLayout\(opt\.id\)\}/);
  assert.match(page, /parseLayoutProfiles\(settings\.invoice_layout_profiles\)/);
  assert.match(page, /invoice_layout_profiles: stringifyLayoutProfiles\(persisted\.profiles\)/);
  assert.match(page, /data: dropUnchangedShared\(designSettings, previous,/);
  assert.match(page, /data: dropUnchangedShared\(\{\s*\.\.\.designSettings,/);
  const masters = readFileSync(new URL("./server/masters.ts", import.meta.url), "utf8");
  assert.match(masters, /invoice_layout_profiles = \$\$\{params\.length\}/);
  const repair = readFileSync(new URL("./books-repair.ts", import.meta.url), "utf8");
  assert.match(repair, /add column if not exists invoice_layout_profiles/);
});
