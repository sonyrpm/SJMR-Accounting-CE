// Fix 946: Save PDF after an invoice sometimes took more than 10 seconds.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { closePdfBrowser, getPdfBrowser, htmlFileToPdf, PDF_BROWSER_IDLE_MS, PRINT_BROWSER_ARGS, slowPdfLine, warmPdfBrowser } from "./print-office.mjs";

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const tempDir = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix946-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test("Fix 946: a network proxy script that never answers does not hold back the page", { skip: process.platform === "linux" ? false : "the proxy script is set through the environment, which only works on Linux", timeout: 40_000 }, async (t) => {
  const { chromium } = await import("playwright");
  const dir = tempDir(t);
  const files = http.createServer((_q, res) => { res.setHeader("content-type", "image/svg+xml"); res.end('<svg xmlns="http://www.w3.org/2000/svg"/>'); });
  const sockets = new Set();
  const silent = net.createServer((s) => { sockets.add(s); s.on("error", () => {}); });
  const port = await listen(files), silentPort = await listen(silent);
  t.after(() => { for (const s of sockets) s.destroy(); silent.close(); files.closeAllConnections(); files.close(); });
  const file = path.join(dir, "page.html");
  fs.writeFileSync(file, `<img src="http://127.0.0.1:${port}/a.svg">page`);
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/_proxy$/i.test(k)));
  env.auto_proxy = `http://localhost:${silentPort}/x.pac`;
  const load = async (args, ms) => {
    const browser = await chromium.launch({ headless: true, channel: "chromium", args, env });
    try {
      const page = await browser.newPage();
      return await page.goto(pathToFileURL(file).href, { waitUntil: "load", timeout: ms }).then(() => true, () => false);
    } finally { await browser.close(); }
  };
  let asBefore;
  try { asBefore = await load([], 2500); } catch { t.skip("the full Chromium is not installed here"); return; }
  assert.equal(asBefore, false, "without the setting even a file of this PC waits for the proxy script");
  assert.equal(await load(PRINT_BROWSER_ARGS, 10_000), true);
});

test("Fix 946: the browser is made ready when a form opens, is kept longer, and is left alone when memory is short", async (t) => {
  t.after(() => closePdfBrowser());
  await closePdfBrowser();
  assert.ok(PDF_BROWSER_IDLE_MS >= 15 * 60 * 1000);
  assert.equal(await warmPdfBrowser({ soon: true, freeBytes: 100 * 1024 * 1024 }), false, "not started on a PC that is short of memory");
  if (!(await warmPdfBrowser({ soon: true, freeBytes: 4e9 }))) { t.skip("no browser in this environment"); return; }
  const kept = await getPdfBrowser();
  assert.equal(kept.contexts().length, 0, "the practice page is closed again");
  assert.equal(await warmPdfBrowser({ soon: true, freeBytes: 0 }), true, "a browser that already runs is only kept");
  const dir = tempDir(t);
  const file = path.join(dir, "a.html");
  fs.writeFileSync(file, `<!doctype html><html><body><div class="invoice-a4">${"Hello ".repeat(400)}</div></body></html>`);
  const times = {};
  assert.equal(await htmlFileToPdf(file, path.join(dir, "a.pdf"), { booksPort: 1, times }), true);
  assert.equal(await getPdfBrowser(), kept);
  assert.deepEqual(Object.keys(times), ["browser", "page", "print"]);
});

test("Fix 946: a slow PDF writes one line that says where the time went", () => {
  assert.equal(slowPdfLine("Invoice", 600, 500, {}), "");
  assert.equal(slowPdfLine("Invoice", 1200, 9000, { browser: 4000, page: 4500, print: 500 }), "[pdf] slow Invoice: 10200 ms (window 1200, main PC 9000: browser 4000, page 4500, print 500)");
  assert.equal(slowPdfLine("Report", "x\n[fake]", 3500), "[pdf] slow Report: 3500 ms (window 0, main PC 3500)");
});

test("Fix 946: the hidden page is taken when it is quiet, not after a fixed wait, and never waits longer than before", async (t) => {
  let browser;
  try { browser = await (await import("playwright")).chromium.launch(); } catch { t.skip("no browser in this environment"); return; }
  t.after(() => browser.close());
  const source = read("src/lib/pdf-service.ts");
  const from = source.indexOf("const QUIET_MS"), to = source.indexOf("export function loadPrintFrame(");
  const code = stripTypeScriptTypes(source.slice(from, to));
  const page = await browser.newPage();
  const waited = (changeFor) => page.evaluate(`(async () => { ${code}
    const start = performance.now();
    const timer = setInterval(() => { if (performance.now() - start < ${changeFor}) document.body.dataset.n = String(performance.now()); }, 10);
    await pageQuiet(document); clearInterval(timer); return performance.now() - start; })()`);
  const still = await waited(0), busy = await waited(150), always = await waited(1e6);
  assert.ok(still >= 55 && still < 250, `a page that is ready: ${still}`);
  assert.ok(busy >= 190, `a page that still changes is waited for: ${busy}`);
  assert.ok(always >= 390 && always < 700, `the longest wait: ${always}`);
});

test("Fix 946: wiring", () => {
  const service = read("src/lib/pdf-service.ts"), run = read("desktop/run.mjs"), shell = read("src/components/app-shell.tsx");
  assert.equal(run.match(/PRINT_BROWSER_ARGS/g).length, 4, "the import, the cheque browser twice and the Edge command");
  assert.match(run, /warmPdfBrowser\(\{ soon: url\.searchParams\.get\("soon"\) === "1", quietMs: userQuietMs \}\)/);
  assert.match(run, /slowPdfLine\(moduleName, body\.windowMs/);
  assert.match(service, /Promise\.allSettled\(urls\.map\(\(url\) => loadPrintFrame\(url\)\)\)/);
  assert.match(shell, /if \(pdfAfterSave && PDF_SOON_PATH\.test\(pathname\)\) warmPdfSoon\(\);/);
  assert.match(shell, /addEventListener\(PRINT_PREVIEW_EVENT, warmPdfSoon\)/);
  const soon = new Function(`return ${service.match(/PDF_SOON_PATH = (\/.+\/);/)[1]}`)();
  for (const p of ["/invoices/new", "/invoices/abc", "/receipts/new", "/purchases/x", "/purchase-orders/x"]) assert.ok(soon.test(p), p);
  for (const p of ["/invoices", "/invoices/", "/customers/x", "/", "/invoice-design"]) assert.ok(!soon.test(p), p);
});
