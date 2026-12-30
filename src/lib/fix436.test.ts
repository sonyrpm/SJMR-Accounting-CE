import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  addPreset,
  EMPTY_HISTORY,
  exportPresetsFile,
  importPresetsFile,
  parseDesignTools,
  parsePresets,
  PRESET_LIMIT,
  presetValues,
  pushHistory,
  redoHistory,
  resetTabValues,
  toolOn,
  undoHistory,
  uniquePresetName,
} from "./design-tools.ts";

const page = readFileSync("src/routes/_authed/invoice-design.tsx", "utf8");
const masters = readFileSync("src/lib/server/masters.ts", "utf8");

test("Fix 436: every design tool is off until switched on, and a sub-tool needs the master switch", () => {
  const off = parseDesignTools("");
  assert.deepEqual(off, { on: false, home: false, undo: false, presets: false });
  assert.deepEqual(parseDesignTools("{bad"), off);
  const subOnly = parseDesignTools(JSON.stringify({ home: true, undo: true, presets: true }));
  assert.equal(toolOn(subOnly, "home"), false, "master off = nothing works");
  const on = parseDesignTools({ on: true, undo: true, extra: true });
  assert.equal(toolOn(on, "undo"), true);
  assert.equal(toolOn(on, "presets"), false);
  assert.equal("extra" in on, false);
});

test("Fix 436: undo / redo keep the order of changes, stay within one layout and drop the oldest after the limit", () => {
  const a = { layout: "tally", values: "A" };
  const b = { layout: "tally", values: "B" };
  const c = { layout: "tally", values: "C" };
  let h = pushHistory(EMPTY_HISTORY, a);
  h = pushHistory(h, b);
  h = pushHistory(h, b); // the same state twice is kept once
  assert.equal(h.past.length, 2);
  let r = undoHistory(h, c);
  assert.deepEqual(r.restore, b);
  r = undoHistory(r.history, b);
  assert.deepEqual(r.restore, a);
  const rr = redoHistory(r.history, a);
  assert.deepEqual(rr.restore, b);
  assert.equal(undoHistory(pushHistory(EMPTY_HISTORY, a), { layout: "zoho", values: "X" }).restore, null, "another layout is not undone into");
  let big = EMPTY_HISTORY;
  for (let i = 0; i < 50; i += 1) big = pushHistory(big, { layout: "tally", values: String(i) }, 40);
  assert.equal(big.past.length, 40);
  assert.equal(big.past[0].values, "10");
  assert.equal(pushHistory(rr.history, c).future.length, 0, "a new change clears Redo");
});

test("Fix 436: Reset a tab puts only that tab back to the standard values", () => {
  const current = {
    invoice_lang: "en",
    invoice_company_size: "large",
    invoice_accent: "#123456",
    invoice_custom_css: ".x{}",
    invoice_print_opts: JSON.stringify({ logo: false, trn: false, showWords: false, signText: "Mine", colUnit: true, borderMm: 0.8 }),
  };
  const header = resetTabValues("header", current);
  const ho = JSON.parse(String(header.invoice_print_opts));
  assert.equal(ho.logo, true);
  assert.equal(ho.trn, true);
  assert.equal(ho.showWords, false, "totals tab untouched");
  assert.equal(ho.signText, "Mine", "signature tab untouched");
  assert.equal(header.invoice_company_size, "medium");
  assert.equal(header.invoice_lang, "en", "layout tab untouched");
  assert.equal(header.invoice_custom_css, ".x{}", "custom style is never reset");
  const table = JSON.parse(String(resetTabValues("table", current).invoice_print_opts));
  assert.equal("colUnit" in table, false, "an option with no standard value is removed (as in a new design)");
  const page2 = resetTabValues("page", current);
  assert.equal("invoice_accent" in page2, false);
  assert.equal(JSON.parse(String(page2.invoice_print_opts)).borderMm, undefined);
});

test("Fix 436: saved designs keep only design values, have unique names and ids, and survive export and import", () => {
  assert.deepEqual(presetValues({ invoice_accent: "#1", stamp_url: "data:x", logo_url: "y", invoice_print_opts: "{}", invoice_header_pt: 10, nested: { a: 1 } }), {
    invoice_accent: "#1",
    invoice_print_opts: "{}",
    invoice_header_pt: 10,
  });
  let list = addPreset([], "Blue", "tally", { invoice_accent: "#00f" });
  list = addPreset(list, "Blue", "tally", { invoice_accent: "#00e" });
  assert.deepEqual(list.map((p) => p.name), ["Blue", "Blue (2)"]);
  assert.notEqual(list[0].id, list[1].id);
  assert.equal(uniquePresetName("blue", list), "blue (3)");
  const file = exportPresetsFile(list);
  const imported = importPresetsFile(file, list, () => true);
  assert.equal(imported.added, 2);
  assert.equal(imported.list.length, 4);
  assert.equal(new Set(imported.list.map((p) => p.id)).size, 4);
  assert.throws(() => importPresetsFile("{}", list, () => true), /not a saved-designs file/);
  const unknown = importPresetsFile(exportPresetsFile([{ ...list[0], layout: "nope" }]), list, (l) => l === "tally");
  assert.equal(unknown.added, 0);
  assert.equal(unknown.skipped, 1);
  let full = list;
  while (full.length < PRESET_LIMIT) full = addPreset(full, "N", "tally", {});
  assert.throws(() => addPreset(full, "One more", "tally", {}), /At most/);
  assert.throws(() => addPreset([], "Huge", "tally", { invoice_custom_css: "x".repeat(250_000) }), /too big/);
  assert.equal(parsePresets("not json").length, 0);
  assert.equal(parsePresets(JSON.stringify([{ name: "", layout: "tally" }, { name: "Ok", layout: "tally", values: {} }])).length, 1);
});

test("Fix 436: the screen and the save are wired as switched (off = old behaviour)", () => {
  // instant saves stay as before unless "One design home" is on
  const settings = readFileSync("src/routes/_authed/settings.tsx", "utf8");
  assert.match(settings, /onChange=\{\(on\) => set\("sales_discount_enable", on\)\}/);
  assert.match(page, /const salesDiscount = Boolean\(settings\?\.sales_discount_enable\)/);
  assert.match(page, /data-discount-readonly/);
  const save = page.slice(page.indexOf("const save = async () =>"), page.indexOf("const layoutLabel"));
  assert.doesNotMatch(save, /sales_discount_enable/);
  assert.match(page, /if \(!homeOn\) void saveSettings\(\{ data: \{ show_tally2_total_row: v \} \}\)/);
  assert.match(page, /if \(homeOn\) \{\n\s+setAutoPdf\(v\);\n\s+return;\n\s+\}\n\s+void saveSettings\(\{ data: \{ auto_download_pdf: v \} \}\)/);
  assert.match(page, /\.\.\.\(homeOn\n\s+\? \{\n\s+auto_download_pdf: autoPdf,\n\s+show_tally2_total_row: showTotalRow,/);
  assert.match(page, /place_of_supply: true/);
  assert.match(page, /\{undoOn && tab !== "voucher" \? \(\n\s+<UndoBar/);
  assert.match(page, /\{presetsOn \? \(\n\s+<PresetsCard/);
  assert.match(page, /can\("settings", "edit"\) \? <DesignToolsSwitches/);
  assert.match(page, /if \(!undoOn \|\| !before \|\| restoring\.current\)/);
  // the server keeps only clean values
  assert.match(masters, /params\.push\(JSON\.stringify\(parseDesignTools\(data\.invoice_design_tools\)\)\)/);
  assert.match(masters, /stringifyPresets\(parsePresets\(data\.invoice_design_presets, \(l\) => known\.has\(l\)\)\)/);
  const migration = readFileSync("migrations/0118_invoice_design_tools.sql", "utf8");
  assert.match(migration, /invoice_design_tools text not null default ''/);
  assert.match(migration, /invoice_design_presets text not null default ''/);
  const repair = readFileSync("src/lib/books-repair.ts", "utf8");
  assert.match(repair, /invoice_design_tools text not null default ''/);
  assert.match(repair, /invoice_design_presets text not null default ''/);
});

test("Fix 436: the stamp and signature pad nudges by a step (it used to jump to the far edge) and the size box is wide enough", () => {
  assert.doesNotMatch(page, /\{ x: -150, y: 100, label: "↖" \}/, "the old pad jumped to -150 / +100");
  assert.match(page, /const MARK_STEPS = \[1, 5, 10\] as const;/);
  assert.match(page, /if \(cell\.dx === 0 && cell\.dy === 0\) return \{ x: 0, y: 0 \};/);
  assert.match(page, /const by = step \* \(big \? 10 : 1\);\n\s+return \{ x: clampOffsetPt\(x \+ cell\.dx \* by\), y: clampOffsetYPt\(y \+ cell\.dy \* by\) \};/);
  assert.match(page, /const next = nudgeMark\(x, y, cell, step, e\.shiftKey\);/);
  assert.match(page, /className="w-16 min-w-16 px-1 text-center" aria-label=\{`\$\{title\} size \(pt\)`\}/);
});
