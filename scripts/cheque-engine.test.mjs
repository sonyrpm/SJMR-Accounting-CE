import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createChequeEngine } from "../desktop/cheque-engine.mjs";
import * as core from "../desktop/cheque-core.mjs";
const root = path.resolve(import.meta.dirname, "..");
const directory = path.join(root, "desktop/cheque-engine");
const { BANK_LAYOUTS } = await import("../src/lib/cheque-bank-layouts.ts");
const golden = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures/cheque-core-golden.json"), "utf8"));
const engine = createChequeEngine();
const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");
const canon = (value) =>
  typeof value === "number" ? value.toFixed(2) : Array.isArray(value) ? value.map(canon) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, canon(v)])) : value;
const request = {
  template: BANK_LAYOUTS.ADCB,
  account: {
    CCAC_CHEQUE_WIDTH: 201.8,
    CCAC_CHEQUE_HEIGHT: 100.9,
    CCAC_FONT_SIZE: 12.5,
    CCAC_SCALE_PCT: 100,
    CCAC_WRAP_CHARS: 40,
    CCAC_PRINTER_OFFSET_X: 5,
    CCAC_PRINTER_OFFSET_Y: 2,
    CCAC_LINE_SPACING: 0,
    CCAC_SHIFT_AC_PAYEE: 0,
  },
  cheque: {
    CCT_PAYEE: "Example Trading",
    CCT_AMOUNT: "1234.50",
    CCT_CURRENCY: "AED",
    CCT_DATE: null,
    CCT_CHEQUE_NO: "000123",
    CCT_CROSSING_OPTION: 1,
    CCT_WORDING: null,
  },
};

test("the JavaScript engine gives the same PDF bytes and direct-print job as the original Python engine", () => {
  assert.ok(golden.cases.length >= 100);
  let refused = 0;
  for (const [i, c] of golden.cases.entries()) {
    const input = { template: BANK_LAYOUTS[c.tid], account: c.account, cheque: c.cheque, action: "pdf" };
    if (c.error) {
      assert.throws(() => core.prepare(input), (e) => e.message === c.error, `case ${i}`);
      refused++;
      continue;
    }
    const { template, data, account } = core.prepare(input);
    assert.equal(sha(core.chequePdf(template, data, account)), c.pdfSha256, `PDF of case ${i}`);
    assert.equal(data.CCT_WORDING, c.words, `words of case ${i}`);
    const job = core.directJob(template, data, account, c.mode, c.orientation);
    if (job.texts.some((t) => /[\u0600-\u06FF]/.test(t.text))) {
      // Arabic is new since the original engine: its text is marked right-to-left and anchored at the
      // right end of its field. Every English cheque still equals the original job.
      assert.ok(job.texts.some((t) => t.rtl === true), `Arabic text of case ${i} is marked right-to-left`);
      continue;
    }
    assert.equal(
      sha(JSON.stringify(canon({ lines: job.lines, texts: job.texts }))),
      c.directSha256,
      `direct job of case ${i}`,
    );
  }
  assert.ok(refused >= 1, "long payees that do not fit are still refused, not cut");
});

test("number text follows Python: ties to even, negative zero, thousands separators", () => {
  assert.equal(core.fixed(12.25, 1), "12.2");
  assert.equal(core.fixed(0.125, 2), "0.12");
  assert.equal(core.fixed(0.375, 2), "0.38");
  assert.equal(core.fixed(2.675, 2), "2.67");
  assert.equal(core.fixed(-0, 4), "-0.0000");
  assert.equal(core.pyRound(1.25, 1), 1.2);
  assert.equal(core.commas(1234567.5, 2), "1,234,567.50");
  assert.equal(core.amountText(10000, core.validateOptions()), "**10,000**");
  assert.equal(core.amountText(12450.75, core.validateOptions()), "**12,450.75**");
});

test("amount in words: English styles, Arabic, 3-decimal currencies", () => {
  assert.equal(core.amountToWords("12450.75", "AED", "standard"), "Twelve Thousand Four Hundred Fifty and Fils 75/100 Only");
  assert.equal(core.amountToWords("12450.75", "AED", "spelled_fils"), "Twelve Thousand Four Hundred Fifty and Seventy Five Fils Only");
  assert.equal(core.amountToWords("1000", "AED", "with_currency"), "Dirhams One Thousand Only");
  assert.equal(core.amountToWords("12.500", "OMR", "standard"), "Twelve and Baisas 500/1000 Only");
  assert.match(core.amountToWords("150", "AED", "standard", "AR"), /^فقط .* لا غير$/);
  assert.deepEqual(core.splitWordsTwoLines("ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE", 20), ["ONE TWO THREE FOUR", "FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE"]);
});

test("engine returns a preview scene and PDF, preserving a blank date", async () => {
  const preview = await engine.execute("preview", request);
  assert.ok(preview.scene.printed.some((i) => i.k === "text" && i.text.includes("Example Trading")));
  assert.ok(preview.scene.guide.length > 5, "paper guide is drawn when there is no photo");
  assert.ok(preview.hitRegions.mmPayee);
  assert.ok(!preview.hitRegions.mmDate);
  assert.match(preview.words, /One Thousand Two Hundred Thirty Four/);
  const pdf = await engine.execute("pdf", request);
  assert.equal(Buffer.from(pdf.pdf, "base64").subarray(0, 5).toString(), "%PDF-");
});

test("invalid amounts, dates and layouts are refused", async () => {
  for (const patch of [
    { cheque: { ...request.cheque, CCT_AMOUNT: "1.001" } },
    { cheque: { ...request.cheque, CCT_DATE: "2026-02-30" } },
    { cheque: { ...request.cheque, CCT_AMOUNT: "0" } },
    { template: { id: "BROKEN", fields: {} } },
  ])
    await assert.rejects(engine.execute("pdf", { ...request, ...patch }));
  assert.throws(() => engine.execute("untrusted-action", {}), /Unknown/);
  const { effectiveLayout, defaultCalibration } = await import("../src/lib/cheque-writer-model.ts");
  const before = Object.getOwnPropertyDescriptors(Object);
  try {
    const result = effectiveLayout(BANK_LAYOUTS.ADCB, { ...defaultCalibration(), offsets: { constructor: { left_mm: 1, top_mm: 1 } } });
    assert.equal(Object.hasOwn(Object, "left_mm"), Object.hasOwn(before, "left_mm"));
    assert.deepEqual(result.fields, BANK_LAYOUTS.ADCB.fields);
  } finally {
    for (const key of ["left_mm", "top_mm"]) if (before[key]) Object.defineProperty(Object, key, before[key]);
    else delete Object[key];
  }
});

test("a blank alignment photo replaces the guide in the preview but never changes the PDF bytes", async () => {
  const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
  const image = await engine.execute("image", { data: pixel });
  assert.equal(image.background.format, "png");
  const withPhoto = { ...request, template: { ...request.template, background_image: image.background } };
  const [a, b, p, q] = await Promise.all([
    engine.execute("pdf", request),
    engine.execute("pdf", withPhoto),
    engine.execute("preview", request),
    engine.execute("preview", withPhoto),
  ]);
  assert.equal(a.pdf, b.pdf);
  assert.ok(p.scene.guide);
  assert.equal(q.scene.guide, null);
  assert.deepEqual(p.scene.printed, q.scene.printed);
  for (const bad of ["!!!", Buffer.from("GIF89a....").toString("base64"), Buffer.alloc(40, 1).toString("base64")])
    await assert.rejects(engine.execute("image", { data: bad }));
  const jpeg = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
  await assert.rejects(engine.execute("image", { data: jpeg.toString("base64") }), /PNG first/);
});

test("Windows print dialog remains restricted to the main program and unavailable on Linux", async () => {
  await assert.rejects(engine.execute("dialog", request), /Windows/);
  const windows = createChequeEngine({ platform: "win32" });
  await assert.rejects(windows.execute("dialog", request, { mainWindow: false }), /main Windows/);
});

test("direct printing sends one job file to the PowerShell helper and removes it afterwards", async () => {
  const calls = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cheque-direct-"));
  const fake = (outputs) => (command, args) => {
    calls.push({ command, args, job: args.includes("-Job") ? JSON.parse(fs.readFileSync(args[args.indexOf("-Job") + 1], "utf8")) : null });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    queueMicrotask(() => {
      child.stdout.emit("data", Buffer.from(outputs.shift() ?? ""));
      child.emit("close", 0);
    });
    return child;
  };
  try {
    const win = createChequeEngine({
      platform: "win32",
      tmp,
      launch: fake(["PRINTED_OK|HP LaserJet|Multi-purpose Tray|Landscape", "CANCELLED", '[{"name":"HP LaserJet","is_default":true,"trays":[{"name":"Tray 1"}]}]']),
    });
    const printed = await win.execute("direct", { ...request, account: { ...request.account, CCAC_PRINTER_NAME: "HP LaserJet", CCAC_ORIENTATION: "Landscape" } }, { mainWindow: true });
    assert.equal(printed.ok, true);
    assert.match(printed.message, /Printed directly to 'HP LaserJet'/);
    const first = calls[0];
    assert.equal(first.command, "powershell.exe");
    assert.ok(first.args.includes("-File") && first.args.includes("-ExecutionPolicy") && first.args.includes("Bypass"));
    assert.equal(first.job.printer_name, "HP LaserJet");
    assert.equal(first.job.show_dialog, false);
    assert.ok(first.job.texts.some((t) => t.text === "Example Trading"));
    assert.deepEqual(fs.readdirSync(tmp), [], "the job file is removed after printing");
    const cancelled = await win.execute("dialog", request, { mainWindow: true });
    assert.equal(cancelled.cancelled, true);
    assert.equal(calls[1].job.show_dialog, true);
    const list = await win.execute("printers");
    assert.equal(list.printers[0].name, "HP LaserJet");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("cheque printing ships as plain files: no Python, no extra program", async () => {
  assert.deepEqual(fs.readdirSync(directory).sort(), ["ChequeDirectPrinter.cs", "NotoNaskhArabic-Regular.ttf", "TemplatePrinter.cs", "cheque-direct.ps1", "template-print.ps1"]);
  for (const name of ["desktop/cheque-core.mjs", "desktop/cheque-engine.mjs"]) {
    const code = fs.readFileSync(path.join(root, name), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    assert.ok(!/python|SJMR_Cheque_Engine|ChequeDirectPrinter\.exe|PyInstaller|pdfium/i.test(code), name);
  }
  const script = fs.readFileSync(path.join(directory, "cheque-direct.ps1"), "utf8");
  assert.ok([...script].every((c) => c === "\n" || c === "\r" || c === "\t" || (c >= " " && c <= "~")), "script is ASCII");
  assert.match(script, /Add-Type -Path \$source/);
  const { shipChequeEngine, ENGINE_FILES } = await import("./cheque-engine-package.mjs");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "cheque-ship-"));
  try {
    shipChequeEngine(directory, path.join(temp, "out"));
    assert.deepEqual(fs.readdirSync(path.join(temp, "out")).sort(), [...ENGINE_FILES].sort());
    assert.throws(() => shipChequeEngine(temp, path.join(temp, "x")), /missing/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  // Community Edition: the Windows installer workflow builds no Python cheque engine either.
  const workflow = fs.readFileSync(path.join(root, ".github/workflows/windows-installer.yml"), "utf8");
  assert.ok(!/SJMR-Cheque-Engine|PyInstaller|SJMR_Cheque_Engine/.test(workflow));
});
