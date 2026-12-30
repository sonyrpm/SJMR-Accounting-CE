// Template Printer inside Write & Print: layout, PDF and printing flow. The six PDFs in scripts/fixtures/template were made by
// the original SJMR Template Printer program; the PDF built here must equal them byte for byte.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createChequeEngine } from "../desktop/cheque-engine.mjs";

const root = path.resolve(import.meta.dirname, "..");
const dir = path.join(import.meta.dirname, "fixtures", "template");
const cases = JSON.parse(fs.readFileSync(path.join(dir, "cases.json"), "utf8"));
const { DEFAULTS, gapLines, orient, plan, positions, sizeFromDpi, verticalLines } = await import("../src/lib/template-layout.ts");
const { buildPdf } = await import("../src/lib/template-pdf.ts");
const { checkTemplateSettings, TEMPLATE_DEFAULTS } = await import("../src/lib/template-settings.ts");
const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} is not near ${b}`);

test("the PDF equals what the original program writes, for every kind of layout", () => {
  for (const [name, over] of Object.entries(cases)) {
    const original = fs.readFileSync(path.join(dir, `${name}.pdf`));
    const m = /\/Width (\d+) \/Height (\d+) \/ColorSpace \/DeviceRGB \/BitsPerComponent 8 \/Filter \/DCTDecode \/Length (\d+) >>\nstream\n/.exec(original.toString("latin1"));
    assert.ok(m, `${name}: picture found`);
    const start = m.index + m[0].length;
    const jpeg = new Uint8Array(original.subarray(start, start + Number(m[3])));
    const mine = Buffer.from(buildPdf(jpeg, Number(m[1]), Number(m[2]), { ...DEFAULTS, ...over }));
    assert.ok(Buffer.compare(original, mine) === 0, `${name}: identical to the original program's PDF`);
  }
});

test("layout rules: the README examples, refusals, centre lines", () => {
  const p = plan(DEFAULTS);
  assert.deepEqual([p.cols, p.rows, p.capacity, p.pages], [1, 2, 2, 1]);
  const [a, b] = positions(DEFAULTS, p, 0);
  near(a.x, 4.05);
  near(a.y, 42.6);
  near(b.y - (a.y + a.h), 10);
  assert.equal(plan({ ...DEFAULTS, copies: 3 }).pages, 2);
  assert.deepEqual(sizeFromDpi(2400, 1200, 300), { width: 203.2, height: 101.6 });
  assert.throws(() => sizeFromDpi(2400, 1200, 0), /positive scan DPI/);
  assert.throws(() => plan({ ...DEFAULTS, width: 205 }), /does not fit at this exact size/);
  assert.throws(() => plan({ ...DEFAULTS, offsetX: 50 }), /outside the paper/);
  assert.deepEqual(orient(210, 297, true), { pageW: 297, pageH: 210 });
  const single = { ...DEFAULTS, copies: 1, hLines: true, vLines: true };
  assert.deepEqual(gapLines(single, plan(single), 0), []);
  assert.deepEqual(verticalLines(single, plan(single), 0), []);
});

test("remembered settings keep only valid values", () => {
  assert.deepEqual(checkTemplateSettings(null), TEMPLATE_DEFAULTS);
  const v = checkTemplateSettings({ width: 150.5, copies: 3.9, borderMm: 9, paper: "A5", landscape: true, junk: 1, hLines: "yes", printer: "HP" });
  assert.equal(v.width, 150.5);
  assert.equal(v.copies, 3);
  assert.equal(v.borderMm, TEMPLATE_DEFAULTS.borderMm, "out of range: default");
  assert.equal(v.paper, "A5");
  assert.equal(v.landscape, true);
  assert.equal(v.hLines, false);
  assert.equal("junk" in v, false);
});

test("the engine prints a template job through template-print.ps1 and removes the job file", async () => {
  const calls = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "template-job-"));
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
      launch: fake(['[{"name":"Office Laser","is_default":true,"papers":[]}]', "PRINTED_OK|Office Laser|1", "CANCELLED"]),
    });
    const list = await win.execute("template-printers");
    assert.equal(list.printers[0].name, "Office Laser");
    assert.ok(calls[0].args.some((a) => a.endsWith("template-print.ps1")), "the template script, not the cheque script");
    const job = { printer_name: "Office Laser", document_name: "SJMR Template Print", show_dialog: false, page_w_mm: 210, page_h_mm: 297, image_base64: "AAAA", border_mm: 0, pages: [{ rects: [{ x: 4, y: 4, w: 100, h: 50 }], lines: [] }] };
    const printed = await win.execute("template-print", job, { mainWindow: false });
    assert.equal(printed.ok, true);
    assert.match(printed.message, /Sent 1 page\(s\) to 'Office Laser'/);
    assert.equal(calls[1].job.pages[0].rects[0].w, 100);
    assert.deepEqual(fs.readdirSync(tmp), [], "the job file is removed after printing");
    await assert.rejects(() => win.execute("template-print", { ...job, show_dialog: true }, { mainWindow: false }), /main Windows program/);
    const cancelled = await win.execute("template-print", { ...job, show_dialog: true }, { mainWindow: true });
    assert.equal(cancelled.cancelled, true);
    await assert.rejects(() => win.execute("template-print", { pages: [] }, {}), /print job is empty/);
    const linux = createChequeEngine({ platform: "linux", tmp });
    assert.deepEqual(await linux.execute("template-printers"), { printers: [] });
    await assert.rejects(() => linux.execute("template-print", job, {}), /requires the main Windows program/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("the template files ship, the script is plain ASCII, and the server actions follow the access rules", () => {
  const directory = path.join(root, "desktop", "cheque-engine");
  const script = fs.readFileSync(path.join(directory, "template-print.ps1"), "utf8");
  assert.ok([...script].every((c) => c === "\n" || c === "\r" || c === "\t" || (c >= " " && c <= "~")), "script is ASCII");
  assert.match(script, /TemplatePrinter\.cs/);
  const packer = fs.readFileSync(path.join(root, "scripts", "cheque-engine-package.mjs"), "utf8");
  assert.match(packer, /template-print\.ps1/);
  assert.match(packer, /TemplatePrinter\.cs/);
  const server = fs.readFileSync(path.join(root, "src", "lib", "server", "cheque-writer.ts"), "utf8");
  assert.match(server, /name: "cheque-writer\.chequeTemplatePrint"/);
  assert.match(server, /chequeTemplatePrint[\s\S]*?requirePrintAccess/, "printing needs the same access as a cheque print");
  assert.match(server, /saveChequeTemplateSettings[\s\S]*?"chequePrint",\s*"edit"/, "saving settings needs edit access");
  const manifest = fs.readFileSync(path.join(root, "desktop", "server-fns-manifest.mjs"), "utf8");
  for (const name of ["chequeTemplatePrinters", "getChequeTemplateSettings", "chequeTemplatePrint", "saveChequeTemplateSettings"]) assert.match(manifest, new RegExp(`cheque-writer\\.${name}`));
});

test("the screen: two tabs, collapsible groups, preview that stays in view", () => {
  const writer = fs.readFileSync(path.join(root, "src", "components", "cheque-writer.tsx"), "utf8");
  assert.match(writer, /Template printer/);
  assert.match(writer, /<TemplatePrinter \/>/);
  assert.match(writer, /tabRef\.current === "write"/, "Ctrl+P prints a cheque only on the Write cheque tab");
  assert.match(writer, /sticky top-0 z-10 lg:top-2/, "the cheque preview is sticky");
  for (const id of ["cw-cheque", "cw-payee", "cw-amount", "cw-cross", "cw-move", "cw-cal", "cw-text", "cw-printer", "cw-photo", "cw-library"]) assert.match(writer, new RegExp(`id="${id}"`));
  const tp = fs.readFileSync(path.join(root, "src", "components", "template-printer.tsx"), "utf8");
  assert.match(tp, /sticky top-0 z-10 lg:top-2/, "the page preview is sticky");
  for (const feature of ["Calculate size from DPI", "Cutting border", "Horizontal centre lines", "Vertical centre lines", "Micro-adjustment", "Reset micro-adjustments", "Windows Print dialog", "Save PDF", "Refresh printers and paper sizes", "Preset: 201.9"]) assert.ok(tp.includes(feature), feature);
});
