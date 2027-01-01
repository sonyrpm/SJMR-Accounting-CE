// Cheque writer: letters in the PDF, three-decimal currencies, a readable printer error, the Arabic name of a payee.
import assert from "node:assert/strict";
import test from "node:test";
import { chequePdf, directJob, pdfMissing, prepare } from "../desktop/cheque-core.mjs";
import { createChequeEngine } from "../desktop/cheque-engine.mjs";
import { keepArabicName } from "../src/lib/arabic-names.ts";
import { BANK_LAYOUTS } from "../src/lib/cheque-bank-layouts.ts";

const account = { CCAC_NO: "1", CCAC_NAME: "T", CCAC_CHEQUE_WIDTH: 190, CCAC_CHEQUE_HEIGHT: 90, CCAC_FONT_SIZE: 12.5, CCAC_SCALE_PCT: 100, CCAC_WRAP_CHARS: 40, CCAC_PRINTER_OFFSET_X: 0, CCAC_PRINTER_OFFSET_Y: 0, CCAC_LINE_SPACING: 0, CCAC_SHIFT_AC_PAYEE: 0 };
const run = (over, action) =>
  prepare({
    template: { ...BANK_LAYOUTS.ADCB, id: "ADCB" }, account, action,
    cheque: { CCT_PAYEE: "SAMPLE CO", CCT_AMOUNT: "10", CCT_CURRENCY: "AED", CCT_DATE: "2026-11-03", CCT_CHEQUE_NO: "000123", CCT_CROSSING_OPTION: 1, CCT_WORDING: null, ...over },
  });

test("the cheque PDF writes curly quotes and dashes and refuses letters it cannot show", () => {
  const p = run({ CCT_PAYEE: "O\u2019Brien \u2013 Co" }, "pdf");
  assert.match(Buffer.from(chequePdf(p.template, p.data, p.account)).toString("latin1"), /\(O\x92Brien \x96 Co\) Tj/);
  assert.throws(() => run({ CCT_PAYEE: "\u0905\u092e\u093f\u0924 Traders" }, "pdf"), /cannot show these letters: \u0905/);
  assert.doesNotThrow(() => run({ CCT_PAYEE: "\u0905\u092e\u093f\u0924 Traders" }, "direct"));
  assert.equal(pdfMissing("Al Noor \u0627\u0644\u0646\u0648\u0631 \u20ac"), "");
});

test("KWD, BHD and OMR print the third decimal when it is used", () => {
  const figures = (over) => {
    const p = run(over, "direct");
    return directJob(p.template, p.data, p.account, "a4_center_tray", "Landscape").texts.map((x) => x.text);
  };
  assert.ok(figures({ CCT_AMOUNT: "1010.125", CCT_CURRENCY: "KWD" }).includes("**1,010.125**"));
  assert.ok(figures({ CCT_AMOUNT: "10.120", CCT_CURRENCY: "OMR" }).includes("**10.12**"));
  assert.ok(figures({ CCT_AMOUNT: "10.50" }).includes("**10.50**"));
  assert.throws(() => figures({ CCT_AMOUNT: "10.125" }));
});

test("a printer list that cannot be read says why", async () => {
  const engine = createChequeEngine({ platform: "win32", powershell: "/no/such/powershell" });
  const result = await engine.execute("printers");
  assert.deepEqual(result.printers, []);
  assert.match(result.note ?? "", /printers could not be read: /);
});

test("an Arabic name never stays for another payee", () => {
  assert.equal(keepArabicName("First Co", "Second Co", true), false);
  assert.equal(keepArabicName("First Co", "Firs"), true);
  assert.equal(keepArabicName("First Co", "Gulf"), false);
  assert.equal(keepArabicName("", "First Co", true), true);
});
