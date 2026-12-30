import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { pdfSaveFolder } from "./pdf-delivery.mjs";
import { closePdfBrowser, getPdfBrowser, htmlFileToPdf } from "./print-office.mjs";

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");

test("Fix 167: every company has its own folder inside PDF_SJMR, by short name", () => {
  const dataRoot = path.join(os.tmpdir(), "sjmr-data");
  const a = pdfSaveFolder({ dataRoot, configured: "", moduleName: "Invoice", companyName: "EXAMPLEWATER" });
  const b = pdfSaveFolder({ dataRoot, configured: "", moduleName: "Invoice", companyName: "Al Noor" });
  assert.equal(a.ok && a.folder, path.join(dataRoot, "PDF_SJMR", "EXAMPLEWATER", "Invoice"));
  assert.equal(b.ok && b.folder, path.join(dataRoot, "PDF_SJMR", "Al Noor", "Invoice"));
  const chosen = pdfSaveFolder({ dataRoot, configured: path.join(os.tmpdir(), "Shared"), moduleName: "Receipt", companyName: "Al Noor" });
  assert.equal(chosen.ok && chosen.folder, path.join(os.tmpdir(), "Shared", "PDF_SJMR", "Al Noor", "Receipt"), "a folder chosen in Settings also gets the company folder");
  const empty = pdfSaveFolder({ dataRoot, configured: "", moduleName: "Invoice", companyName: "  " });
  assert.equal(empty.ok && empty.folder, path.join(dataRoot, "PDF_SJMR", "Company", "Invoice"));
  const evil = pdfSaveFolder({ dataRoot, configured: "", moduleName: "Invoice", companyName: "..\\..\\x/../y" });
  assert.ok(evil.ok && evil.folder.startsWith(path.join(dataRoot, "PDF_SJMR") + path.sep) && !evil.folder.split(path.sep).includes(".."), "a company name cannot leave PDF_SJMR");
});

test("Fix 167: the short name is saved in Settings and read by the PDF route", () => {
  assert.match(read("migrations/0086_company_short_name.sql"), /company_short_name text/);
  assert.match(read("src/lib/books-repair.ts"), /company_short_name text/);
  assert.match(read("src/lib/server/masters.ts"), /"company_name", "company_short_name"/);
  assert.match(read("src/routes/_authed/settings.tsx"), /Company short name \(PDF folder\)/);
  const run = read("desktop/run.mjs");
  assert.match(run, /company_short_name \|\| ""\)\.trim\(\) \|\| String\(rows\[0\]\?\.company_name/);
});

test("Fix 167: the PDF browser is kept and reused, and the PDF is the same as the one made with a new browser", async (t) => {
  let first;
  try {
    first = await getPdfBrowser();
  } catch {
    t.skip("no browser in this environment");
    return;
  }
  assert.equal(await getPdfBrowser(), first, "the second PDF uses the same browser");
  const rows = Array.from({ length: 40 }, (_, i) => `<tr><td>${i + 1}</td><td>Item ${i + 1}</td><td>${(i * 12).toFixed(2)}</td></tr>`).join("");
  const html = `<!doctype html><html><head><style>@page{size:A4;margin:0}body{font-family:Arial}.invoice-a4{width:210mm;height:297mm;padding:10mm;box-sizing:border-box;background:#eef}td{border:1px solid #000}</style></head><body><div class="invoice-a4"><h1>Tax Invoice</h1><table>${rows}</table></div></body></html>`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-pdf167-"));
  try {
    const fileA = path.join(dir, "a.html");
    const fileB = path.join(dir, "b.html");
    fs.writeFileSync(fileA, html);
    fs.writeFileSync(fileB, html);
    const t0 = Date.now();
    assert.equal(await htmlFileToPdf(fileA, path.join(dir, "a.pdf"), { booksPort: 1 }), true);
    assert.equal(await htmlFileToPdf(fileB, path.join(dir, "b.pdf"), { booksPort: 1 }), true);
    assert.ok(Date.now() - t0 < 20000);
    // the way every PDF was made before: a new browser and "network idle"
    const { chromium } = await import("playwright");
    const old = await chromium.launch({ headless: true });
    const page = await (await old.newContext({ javaScriptEnabled: false })).newPage();
    await page.emulateMedia({ media: "print" });
    await page.goto(pathToFileURL(fileA).href, { waitUntil: "networkidle" });
    await page.pdf({ path: path.join(dir, "old.pdf"), printBackground: true, preferCSSPageSize: true, displayHeaderFooter: false, margin: { top: "0", right: "0", bottom: "0", left: "0" }, format: "A4" });
    await old.close();
    const strip = (buf) => buf.toString("latin1").replace(/\/(CreationDate|ModDate)\s*\([^)]*\)/g, "").replace(/\/ID\s*\[[^\]]*\]/g, "").replace(/\/Title \([^)]*\)/g, "");
    const neu = fs.readFileSync(path.join(dir, "a.pdf"));
    const second = fs.readFileSync(path.join(dir, "b.pdf"));
    const prev = fs.readFileSync(path.join(dir, "old.pdf"));
    assert.equal(strip(neu), strip(prev), "same PDF content as before");
    assert.equal(strip(second), strip(prev), "the second PDF from the kept browser is also the same");
    assert.equal((prev.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length, (neu.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length);
  } finally {
    await closePdfBrowser();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Fix 167: a dead kept browser is replaced and the PDF still comes out", async (t) => {
  let browser;
  try {
    browser = await getPdfBrowser();
  } catch {
    t.skip("no browser in this environment");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-pdf167b-"));
  try {
    await browser.close(); // the kept browser dies
    const file = path.join(dir, "c.html");
    fs.writeFileSync(file, `<!doctype html><html><body><div class="invoice-a4">${"Hello ".repeat(400)}</div></body></html>`);
    assert.equal(await htmlFileToPdf(file, path.join(dir, "c.pdf"), { booksPort: 1 }), true);
    assert.notEqual(await getPdfBrowser(), browser);
  } finally {
    await closePdfBrowser();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Fix 167: wiring — warm route is guarded, the window asks for it, the page waits for requests and fonts", () => {
  const po = read("desktop/print-office.mjs");
  assert.match(po, /"\/__desktop\/pdf-warm"/);
  assert.match(po, /waitUntil: "load"/);
  assert.match(po, /document\.fonts\.ready/);
  assert.match(po, /PDF_BROWSER_IDLE_MS = 15 \* 60 \* 1000/);
  assert.match(read("desktop/run.mjs"), /url\.pathname === "\/__desktop\/pdf-warm"/);
  const svc = read("src/lib/pdf-service.ts");
  assert.match(svc, /warmPdfServer\(\);\s*\n\s*const filename = pdfFileName/);
  assert.match(svc, /\/__desktop\/pdf-warm/);
});
