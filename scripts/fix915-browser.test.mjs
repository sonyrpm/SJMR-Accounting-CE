// Fix 915: the company chooser of the sign-in screen and of Sign out in a real browser (main PC answers are stand-ins).
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const SHOTS = process.env.SJMR_TEST_SCREENSHOTS || path.join(os.tmpdir(), "sjmr-test-shots");
const src = (p) => JSON.stringify(path.join(root, "src", p));


test("Fix 915: chooser warns about other users, shows a wrong password, and a remembered company opens without a second sign-in", { timeout: 120000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-chooser-"));
  const entry = path.join(tmp, "entry.tsx");
  fs.writeFileSync(entry, `import React from 'react';import {createRoot} from 'react-dom/client';import {LoginForm} from ${src("components/login-form.tsx")};import {SignOutChooser} from ${src("components/sign-out-chooser.tsx")};
    const h=React.createElement;createRoot(document.getElementById('app')).render(window.chooser?h(SignOutChooser,{currentName:'Acme',userName:'Ada',onCancel(){},onJustSignOut(){},onSignOutAll(){},onOpen:async id=>{window.opened=id}}):h(LoginForm,{onEntered(){window.entered=true}}));`);
  const list = `{active:'main',companies:[{id:'main',name:'Acme',country:'AE'},{id:'c2',name:'Second Trading',country:'AE'}],remember:{enabled:true,hours:12},parked:{c2:{until:new Date(Date.now()+3600000).toISOString(),users:['Ada']}},others:window.others||[]}`;
  const mocks = {
    "@/components/brand-footer": "import React from 'react';export const BrandFooter=()=>null;export const usePublicBranding=()=>null;",
    "@/components/pending-company": "export const PendingCompanySetup=()=>null;",
    "@/components/demo-only-create": "export const DemoOnlyCreate=()=>null;",
    "@/lib/super-admin": "export const isSuperAdminUser=()=>false;",
    "@/lib/local-db": "export const warmupBooks=async()=>({});export const booksReady=async()=>{};",
    "@/lib/server/masters": "export const getMe=async()=>({});",
    "@/lib/kept-signin": "export const hasKeptSignIn=()=>false;export const restoreKeptSignIn=async()=>false;",
    "@/lib/lan-sql": "export const readDesktopMeta=async()=>({});export const booksStatus=async()=>({companyId:window.now||'main',companyName:'Acme'});",
    "@/lib/license-status": "export const officeLicense=()=>({});",
    "@/lib/office-sign-in": "export const mapOfficeReachError=e=>e.message;export const signInThenWarm=async()=>{throw Error('no')};",
    "@/lib/local-session": "export const enterBooks=()=>{window.entered=true};export const persistLocalUser=u=>{window.user=u};export const peekLocalUser=()=>null;export const clearLocalUser=()=>{};",
    "@/lib/local-auth": "export const restoreNetSession=id=>{window.net=id;return true};export const netSessionId=()=>'';",
    "@/lib/companies": `const list=()=>(${list});export const listCompanies=async()=>list();export const onlyDemoCompanies=()=>false;export const engineMark=()=>({code:'PST',title:'PostgreSQL'});export const otherUsers=(l,out='')=>l.others.filter(o=>o.where!==out).map(o=>o.name+' ('+o.where+')');export const openCompanyOnServer=async d=>{(window.opens||=[]).push(d);if(d.password!=='right')throw Error('Wrong username or password');window.now=d.id;return list()};`,
  };
  const { rolldown } = await import(pathToFileURL(require.resolve("rolldown")).href);
  let browser;
  try {
    const bundle = await rolldown({
      input: entry, platform: "browser", cwd: root, transform: { jsx: "react-jsx", define: { "process.env.NODE_ENV": '"test"' } },
      plugins: [{ name: "fixture", resolveId(s) { if (s in mocks) return "\0f:" + s; if (s.startsWith("@/")) { const p = path.join(root, "src", s.slice(2)); return fs.existsSync(p + ".tsx") ? p + ".tsx" : p + ".ts"; } return /^react(-dom)?(\/|$)/.test(s) || s === "lucide-react" ? require.resolve(s) : null; }, load(id) { return id.startsWith("\0f:") ? mocks[id.slice(3)] : null; } }],
    });
    const code = (await bundle.generate({ format: "iife" })).output[0].code; await bundle.close();
    const { compile } = await import(pathToFileURL(require.resolve("@tailwindcss/node")).href), { Scanner } = require("@tailwindcss/oxide");
    const compiler = await compile(fs.readFileSync(path.join(root, "src/styles.css"), "utf8"), { base: root, onDependency() {} });
    const css = compiler.build(new Scanner({ sources: [{ base: path.join(root, "src"), pattern: "**/*.{ts,tsx}", negated: false }] }).scan());
    fs.mkdirSync(SHOTS, { recursive: true });
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1000, height: 760 } });
    await context.route("http://sjmr.test/**", (r) => r.request().url().includes("heartbeat") ? r.fulfill({ contentType: "application/json", body: '{"ok":true}' }) : r.fulfill({ contentType: "text/html", body: `<!doctype html><style>${css}</style><div id="app"></div>` }));
    const open = async (vars) => {
      const page = await context.newPage(); page.setDefaultTimeout(6000); page.errors = []; page.on("pageerror", (e) => page.errors.push(e.message));
      await page.goto("http://sjmr.test/");
      await page.evaluate((v) => { Object.assign(window, v); sessionStorage.setItem("sjmr.remembered.c2", JSON.stringify({ user: { id: "u1", displayName: "Ada" }, net: "net-session-of-ada-1", until: Date.now() + 3600000, savedAt: 1 })); }, vars);
      await page.addScriptTag({ content: code }); return page;
    };
    // sign-in screen
    let page = await open({ others: [{ name: "Rashid", where: "office network" }, { name: "Ada", where: "main PC" }] });
    await page.getByRole("button", { name: "Switch company" }).click(); const card = page.locator("[data-chooser-card=remembered]"); await card.waitFor();
    await page.getByLabel("Admin username").fill("ada"); await page.getByLabel("Password").first().fill("wrong"); await card.getByRole("button", { name: "Open" }).click();
    const warn = page.getByText("Rashid (office network)"); await warn.waitFor(); assert.equal(await page.getByText("Ada (main PC)").count(), 0); assert.equal(await page.evaluate(() => window.opens), undefined);
    await page.screenshot({ path: path.join(SHOTS, "fix915-warn.png") });
    await page.getByRole("button", { name: "Cancel" }).click(); assert.equal(await warn.count(), 0);
    await card.getByRole("button", { name: "Open" }).click(); await page.getByRole("button", { name: "Switch anyway" }).click();
    const wrong = page.getByText("Wrong username or password"); await wrong.first().waitFor(); assert.ok(await wrong.first().isVisible(), "seen in the chooser, not in the hidden form");
    await page.evaluate(() => { window.others = []; }); await page.getByLabel("Password").first().fill("right"); await card.getByRole("button", { name: "Open" }).click();
    await page.waitForFunction(() => window.entered === true); assert.deepEqual(await page.evaluate(() => [window.net, window.user.displayName, window.opens.at(-1).id]), ["net-session-of-ada-1", "Ada", "c2"]); assert.deepEqual(page.errors, []); await page.close();
    // Sign out
    page = await open({ chooser: true, others: [{ name: "Rashid", where: "office network" }] });
    await page.locator("[data-chooser-card=remembered]").getByRole("button", { name: "Open" }).click(); await page.getByText("Rashid (office network)").waitFor(); assert.equal(await page.evaluate(() => window.opened), undefined);
    await page.getByRole("button", { name: "Switch anyway" }).click(); await page.waitForFunction(() => window.opened === "c2"); assert.deepEqual(page.errors, []);
  } finally { await browser?.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
