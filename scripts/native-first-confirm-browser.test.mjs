import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { chromium } from "playwright";
import { rolldown } from "rolldown";

const root = process.env.SJMR_TEST_REPO || path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(root, "package.json"));

test("first-save name button fills the actual dialog, preserves mismatch errors and never submits by itself", { skip: BROWSER_SKIP, timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-first-dialog-"));
  let browser;
  try {
    const entry = path.join(dir, "entry.tsx");
    fs.writeFileSync(entry, `import React,{useEffect} from 'react';import{createRoot}from'react-dom/client';import{TypedConfirmDialog}from'@/components/confirm-dialog';import{confirmFirstNativeWrite}from'@/lib/server-fn-client';function App(){useEffect(()=>{window.ready=true},[]);return <TypedConfirmDialog/>}createRoot(document.getElementById('app')).render(<App/>);window.begin=()=>{window.result=null;void confirmFirstNativeWrite({}).then(v=>window.result=v)};`);
    const mocks = {
      "@/lib/lan-sql": "export const lanAuthHeaders=async()=>({});export const isLanSql=()=>true;",
      "@/lib/local-db": "export const getLocalSql=async()=>({});",
      "@/lib/office-bridge": "export const officeBridge=()=>null;",
      "@/components/ui": `import React from 'react';export const Button=({variant,...p})=>React.createElement('button',p);export const Card=p=>React.createElement('div',p);export const Input=p=>React.createElement('input',p);`,
    };
    const bundle = await rolldown({ input: entry, platform: "browser", cwd: root, transform: { jsx: "react-jsx", define: { "process.env.NODE_ENV": '"test"' } }, plugins: [{ name: "first-dialog-fixture", resolveId(s) {
      if (s in mocks) return "\0fixture:" + s;
      if (s.startsWith("@/")) { const p = path.join(root, "src", s.slice(2)); return fs.existsSync(p + ".tsx") ? p + ".tsx" : p + ".ts"; }
      if (["react", "react-dom/client", "react/jsx-runtime"].includes(s)) return require.resolve(s);
    }, load(id) { if (id.startsWith("\0fixture:")) return mocks[id.slice(9)]; } }] });
    const output = await bundle.generate({ format: "iife" }); await bundle.close();
    browser = await chromium.launch({ headless: true });
    for (const width of [1366, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [], submitted = [];
      let statusFails = false;
      page.on("pageerror", e => errors.push(e.message));
      await page.route("**/*", async route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === "/") return route.fulfill({ contentType: "text/html", body: '<div id="app"></div>' });
        if (pathname === "/__desktop/books-status") return route.fulfill(statusFails ? { status: 503, json: {} } : { json: { companyName: "Example Long Company Name" } });
        if (pathname === "/__desktop/books-confirm-native") {
          const body = route.request().postDataJSON(); submitted.push(body.companyName);
          const ok = body.companyName === "Example Long Company Name";
          return route.fulfill({ status: ok ? 200 : 400, json: ok ? { ok: true } : { ok: false, error: "Type the company name exactly to confirm." } });
        }
        return route.abort();
      });
      await page.goto("http://localhost:8917/"); await page.addScriptTag({ content: output.output[0].code });
      await page.waitForFunction(() => window.ready); await page.evaluate(() => window.begin());
      const dialog = page.getByRole("dialog"); await dialog.waitFor();
      const input = dialog.getByRole("textbox"), confirm = dialog.getByRole("button", { name: "Confirm and save", exact: true });
      assert.equal(await confirm.isDisabled(), true);
      await input.fill("Missing letter"); await confirm.click();
      await dialog.getByRole("alert").waitFor(); assert.equal(submitted.length, 1);
      const fill = dialog.getByRole("button", { name: "Use the company name", exact: true });
      assert.equal(await fill.count(), 1, "the actual first-save dialog offers the name button");
      await fill.click(); assert.equal(await input.inputValue(), "Example Long Company Name");
      assert.equal(await dialog.getByRole("alert").count(), 0);
      assert.equal(submitted.length, 1, "filling the name never confirms the move");
      await confirm.click(); await page.waitForFunction(() => window.result === true);
      assert.deepEqual(submitted, ["Missing letter", "Example Long Company Name"]); assert.deepEqual(errors, []);
      statusFails = true; await page.evaluate(() => window.begin()); await dialog.waitFor();
      assert.equal(await dialog.getByRole("button", { name: "Use the company name", exact: true }).count(), 0);
      await input.fill("Example Long Company Name"); await confirm.click();
      await page.waitForFunction(() => window.result === true);
      assert.equal(submitted.length, 3, "manual typing still works if the name status cannot be read");
      await page.close();
    }
  } finally { await browser?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
