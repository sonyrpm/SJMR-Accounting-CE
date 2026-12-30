import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { arabicFontLoaded, setArabicFont, shapeVisual, visualRuns } from "../desktop/cheque-arabic.mjs";
import * as core from "../desktop/cheque-core.mjs";
import { createChequeEngine } from "../desktop/cheque-engine.mjs";
import { suggestArabic } from "../src/lib/arabic-names.ts";
import { effectiveLayout, defaultCalibration, dragKeys } from "../src/lib/cheque-writer-model.ts";

const root = path.resolve(import.meta.dirname, "..");
const { BANK_LAYOUTS: layouts } = await import("../src/lib/cheque-bank-layouts.ts");
const font = fs.readFileSync(path.join(root, "desktop/cheque-engine/NotoNaskhArabic-Regular.ttf"));
const account = { CCAC_NO: "123", CCAC_NAME: "Test", CCAC_CHEQUE_WIDTH: 190, CCAC_CHEQUE_HEIGHT: 90, CCAC_FONT_SIZE: 12.5, CCAC_SCALE_PCT: 100, CCAC_WRAP_CHARS: 40, CCAC_PRINTER_OFFSET_X: 0, CCAC_PRINTER_OFFSET_Y: 0, CCAC_LINE_SPACING: 0, CCAC_SHIFT_AC_PAYEE: 0 };
const cheque = (over = {}) => ({ CCT_PAYEE: "SAMPLE CO", CCT_AMOUNT: "12345.50", CCT_CURRENCY: "AED", CCT_DATE: "2026-11-03", CCT_CHEQUE_NO: "000123", CCT_CROSSING_OPTION: 1, CCT_WORDING_STYLE: "spelled_fils", ...over });
const run = (over, action = "pdf", extra = {}) => core.prepare({ template: { ...layouts.ADCB, id: "ADCB" }, account, cheque: cheque(over), action, ...extra });

test("Arabic letters are joined and ordered right to left, Latin names keep their order", () => {
  setArabicFont(font);
  assert.ok(arabicFontLoaded());
  assert.deepEqual([...shapeVisual("محمد")].map((c) => c.codePointAt(0)), [0xfeaa, 0xfee4, 0xfea4, 0xfee3]);
  const runs = visualRuns("شركة ABC 123");
  assert.equal(runs[0].text, "ABC 123");
  assert.equal(runs[0].arabic, false);
  assert.equal([...shapeVisual("لا")].length, 1);
});

test("an Arabic cheque PDF embeds the Arabic font; an English one stays as it was", () => {
  setArabicFont(font);
  const english = run({});
  assert.ok(!Buffer.from(core.chequePdf(english.template, english.data, english.account)).includes("FontFile2"));
  const arabic = run({ CCT_PAYEE: "شركة الخليج للتجارة ذ.م.م ABC", CCT_WORDING_STYLE: "AR" });
  const pdf = Buffer.from(core.chequePdf(arabic.template, arabic.data, arabic.account));
  assert.ok(pdf.includes("/Subtype /Type0") && pdf.includes("FontFile2") && pdf.includes("Identity-H"));
  const job = core.directJob(arabic.template, arabic.data, arabic.account, "a4_center_tray", "Landscape");
  const t = job.texts.find((x) => x.rtl);
  assert.ok(t && t.anchored && t.x_mm > 60);
});

test("the engine loads the Arabic font by itself the first time Arabic is printed", async () => {
  setArabicFont(null);
  const engine = createChequeEngine({ platform: "linux" });
  const request = { template: { ...layouts.ADCB, id: "ADCB" }, account, cheque: cheque({ CCT_PAYEE: "شركة النور" }) };
  const result = await engine.execute("pdf", request);
  assert.ok(Buffer.from(result.pdf, "base64").includes("FontFile2"));
  setArabicFont(null);
  const missing = createChequeEngine({ platform: "linux", fontFile: path.join(root, "no-such-font.ttf") });
  await assert.rejects(missing.execute("pdf", request), /Arabic font file is missing/);
});

test("every piece of writing can be grabbed on its own; a layout key like 'constructor' cannot break the layout", () => {
  setArabicFont(font);
  const { template, data, account: acc } = run({}, "preview");
  const view = core.chequePreview(template, data, acc, true);
  for (const key of ["mmPayee", "mmD1", "mmAmount", "mmAmountText1", "crossing", "mmNoBearer"]) assert.ok(view.hitRegions[key], `${key} has its own area`);
  assert.deepEqual(dragKeys("crossing"), ["lnPayee1", "lnPayee2"]);
  assert.deepEqual(dragKeys("constructor"), ["constructor"]);
  const moved = effectiveLayout(layouts.ADCB, { ...defaultCalibration(), offsets: { mmNoBearer: { left_mm: 1, top_mm: 1 }, constructor: { left_mm: 1, top_mm: 1 } } });
  assert.ok(moved.fields.mmNoBearer);
  assert.ok(!Object.hasOwn(moved.fields, "constructor"));
});

test("crossing option 4 draws the two lines without any text; the date moves as one piece", () => {
  const a = run({ CCT_CROSSING_OPTION: 1 }, "direct");
  const b = run({ CCT_CROSSING_OPTION: 4 }, "direct");
  const ja = core.directJob(a.template, a.data, a.account, "a4_center_tray", "Landscape");
  const jb = core.directJob(b.template, b.data, b.account, "a4_center_tray", "Landscape");
  assert.equal(jb.lines.length, ja.lines.length);
  assert.equal(jb.texts.length, ja.texts.length - 1);
  assert.ok(!jb.texts.some((t) => /A\/C PAYEE|NEGOTIABLE/.test(t.text)));
  const moved = effectiveLayout(layouts.ADCB, { ...defaultCalibration(), offsets: Object.fromEntries(dragKeys("mmY3").map((k) => [k, { left_mm: 4, top_mm: 0 }])) });
  for (const k of ["mmD1", "mmD2", "mmM1", "mmY1", "mmY4"]) if (layouts.ADCB.fields[k]) assert.equal(moved.fields[k].left_mm, layouts.ADCB.fields[k].left_mm + 4);
});

test("a test print draws the cheque outline; nothing else changes", () => {
  const plain = run({}, "direct");
  const outlined = run({}, "direct", { outline: true });
  const a = core.directJob(plain.template, plain.data, plain.account, "a4_center_tray", "Landscape");
  const b = core.directJob(outlined.template, outlined.data, outlined.account, "a4_center_tray", "Landscape");
  assert.equal(b.lines.length, a.lines.length + 4);
  assert.deepEqual(b.texts, a.texts);
});

test("Arabic name suggestions", () => {
  assert.equal(suggestArabic("Mohammed Ali Trading LLC"), "محمد علي للتجارة ذ.م.م");
  assert.equal(suggestArabic("Al Noor General Trading Co"), "شركة النور العامة للتجارة");
});
