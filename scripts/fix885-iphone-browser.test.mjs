// Fix 885: SJMR on an iPhone, in a browser that says it is one: every saved file goes to the iPhone's own Share, and a phone browser shows Android and iPhone.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";

const root = path.resolve(import.meta.dirname, ".."), require = createRequire(import.meta.url), src = path.join(root, "src");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-ip885-")));
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; SM-S938B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const SMALL = Buffer.alloc(300_000, 7);
let server, browser, base, cut = false;

test.before(async () => {
  const entry = path.join(tmp, "entry.tsx");
  fs.writeFileSync(entry, `import { createRoot } from "react-dom/client"; import * as iphone from "@/lib/iphone"; import { IphoneFileSheet } from "@/components/iphone-file-sheet"; import { PhoneBrowserHint } from "@/components/phone-browser-hint";
    window.iphone = iphone; createRoot(document.getElementById("root")).render(<><IphoneFileSheet /><PhoneBrowserHint /></>);`);
  const { rolldown } = await import(pathToFileURL(createRequire(require.resolve("vite")).resolve("rolldown")).href);
  const file = (base) => [".ts", ".tsx"].map((x) => base + x).find((x) => fs.existsSync(x));
  const bundle = await rolldown({ input: entry, platform: "browser", cwd: root, transform: { jsx: "react-jsx", define: { "process.env.NODE_ENV": '"production"' } }, plugins: [{ name: "page", resolveId: (id) => (id.startsWith("@/") ? file(path.join(src, id.slice(2))) : /^[a-z@]/.test(id) ? require.resolve(id) : null) }] });
  const script = (await bundle.generate({ format: "iife" })).output[0].code; await bundle.close();
  server = http.createServer((q, r) => {
    if (q.url === "/page.js") { r.setHeader("content-type", "text/javascript"); r.end(script); return; }
    if (q.url.startsWith("/__desktop/files/get")) { r.setHeader("content-type", "application/pdf"); r.setHeader("content-length", SMALL.length); r.setHeader("content-disposition", 'attachment; filename="scan.pdf"'); if (cut) { r.write(SMALL.subarray(0, 1000)); setTimeout(() => r.destroy(), 50); } else r.end(SMALL); return; }
    r.setHeader("content-type", "text/html"); r.end("<!doctype html><div id=root></div><script src=/page.js></script>");
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok)); base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
test.after(async () => { await browser?.close(); server?.closeAllConnections(); server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

/** `share` = what the iPhone's Share does: "ok", "tap" (wants a new tap first), "close" or "none" (a plain http address). */
async function open(userAgent, { share = "ok", touch = 5, icon = false } = {}) {
  const context = await browser.newContext({ userAgent, viewport: { width: 390, height: 844 }, hasTouch: true });
  await context.addInitScript(({ share, touch, icon }) => {
    Object.defineProperty(navigator, "maxTouchPoints", { get: () => touch });
    if (icon) Object.defineProperty(navigator, "standalone", { get: () => true });
    window.shared = []; let first = true;
    const give = (d) => { if (share === "close") return Promise.reject(new DOMException("closed", "AbortError")); if (share === "tap" && first) { first = false; return Promise.reject(new DOMException("no tap", "NotAllowedError")); } window.shared.push(...d.files.map((f) => [f.name, f.type, f.size])); return Promise.resolve(); };
    Object.defineProperty(navigator, "share", { value: share === "none" ? undefined : give, configurable: true });
    Object.defineProperty(navigator, "canShare", { value: share === "none" ? undefined : () => true, configurable: true });
  }, { share, touch, icon });
  const page = await context.newPage(); const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base); await page.waitForFunction(() => window.iphone);
  return { page, errors, end: () => context.close() };
}
/** The way about twenty screens of SJMR save a file: made, clicked and forgotten in one go. */
const save = (page, name, type) => page.evaluate(({ name, type }) => { const url = URL.createObjectURL(new Blob(["abc"], { type })), a = document.createElement("a"); a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url); }, { name, type });
const sheet = (page) => page.getByRole("dialog");

test("a file SJMR makes waits for one tap and goes to the iPhone's Share", async () => {
  const { page, errors, end } = await open(IPHONE);
  await save(page, "Sales 12/2026.xlsx", "");
  await sheet(page).getByText("File ready").waitFor();
  await sheet(page).getByRole("button", { name: "Share" }).click();
  await sheet(page).waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => window.shared), [["Sales 12-2026.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 3]]);
  assert.deepEqual(errors, []); await end();
});

test("a PDF to print says so; a refused first tap and a closed Share keep the file", async () => {
  const again = await open(IPHONE, { share: "tap" });
  await again.page.evaluate(() => window.iphone.offerFile(new Blob(["%PDF"], { type: "application/pdf" }), "FZ-INV-2026-0001.pdf", { print: true }));
  await sheet(again.page).getByText("choose Print").waitFor();
  await sheet(again.page).getByRole("button", { name: "Share" }).click(); await sheet(again.page).getByText("Tap the button once more.").waitFor();
  await sheet(again.page).getByRole("button", { name: "Share" }).click(); await sheet(again.page).waitFor({ state: "detached" });
  assert.equal((await again.page.evaluate(() => window.shared)).length, 1); await again.end();
  const closed = await open(IPHONE, { share: "close" });
  await save(closed.page, "a.pdf", "application/pdf"); await sheet(closed.page).getByRole("button", { name: "Share" }).click();
  await closed.page.waitForTimeout(100); assert.equal(await sheet(closed.page).count(), 1, "the file is still there");
  await sheet(closed.page).getByRole("button", { name: "Close" }).click(); assert.equal(await sheet(closed.page).count(), 0); await closed.end();
});

test("a file of the Files page is fetched whole; a lost connection says so and gives no half file", async () => {
  const { page, end } = await open(IPAD);
  const get = () => page.evaluate(() => { const a = document.createElement("a"); a.href = "/__desktop/files/get?t=1"; a.download = "scan.pdf"; document.body.append(a); a.click(); a.remove(); });
  await get(); await sheet(page).getByRole("button", { name: "Share" }).click(); await sheet(page).waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => window.shared), [["scan.pdf", "application/pdf", SMALL.length]]);
  cut = true;
  try { await get(); await sheet(page).getByText("The connection was lost. Start it again.").waitFor(); assert.equal(await sheet(page).getByRole("button", { name: "Share" }).count(), 0); } finally { cut = false; }
  await end();
});

test("a plain http address has no Share: a real Save link is there and really downloads", async () => {
  const { page, end } = await open(IPHONE, { share: "none" });
  await save(page, "book.csv", "text/csv");
  const [got] = await Promise.all([page.waitForEvent("download"), sheet(page).getByRole("link", { name: "Save" }).click()]);
  assert.equal(got.suggestedFilename(), "book.csv"); await end();
});

test("a computer, a Mac and an Android phone save files as before", async () => {
  for (const [agent, touch] of [[ANDROID, 5], [IPAD, 0]]) {
    const { page, end } = await open(agent, { touch });
    const [got] = await Promise.all([page.waitForEvent("download"), save(page, "x.csv", "text/csv")]);
    assert.equal(got.suggestedFilename(), "x.csv"); assert.equal(await sheet(page).count(), 0); await end();
  }
});

test("a phone browser shows Android and iPhone, its own phone first, until it is closed", async () => {
  for (const [agent, own] of [[IPHONE, "iPhone"], [ANDROID, "Android"]]) {
    const { page, end } = await open(agent), hint = page.getByRole("complementary", { name: "SJMR on this phone" });
    await hint.getByRole("radio", { name: own, checked: true }).waitFor();
    await hint.getByRole("radio", { name: "Android" }).click();
    assert.equal(await hint.getByRole("link", { name: "Download the Android app" }).getAttribute("href"), "https://sjmrsoft.com/downloads/SjmrAccounting.apk");
    await hint.getByRole("radio", { name: "iPhone" }).click(); await hint.getByText("Tap Add to Home Screen, then Add.").waitFor();
    await hint.getByRole("button", { name: "Close" }).click(); await page.reload(); await page.waitForFunction(() => window.iphone); await page.waitForTimeout(100);
    assert.equal(await hint.count(), 0); await end();
  }
  for (const [agent, more] of [[`${ANDROID} SJMRAndroid/1.1.135`, {}], [IPHONE, { icon: true }], [IPAD, { touch: 0 }]]) {
    const { page, end } = await open(agent, more); await page.waitForTimeout(100); assert.equal(await page.getByRole("complementary").count(), 0, agent); await end();
  }
});

test("the name and icons of the Home Screen exist", () => {
  const m = JSON.parse(fs.readFileSync(path.join(root, "public/manifest.webmanifest"), "utf8"));
  assert.deepEqual([m.start_url, m.scope, m.display, m.short_name], ["/", "/", "standalone", "SJMR CE"]);
  for (const icon of m.icons) assert.ok(fs.existsSync(path.join(root, "public", icon.src)), icon.src);
});
