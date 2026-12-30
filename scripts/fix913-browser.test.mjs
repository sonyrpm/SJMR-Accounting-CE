// Fix 913: the two VAT cards after a period is submitted and paid, in a real browser (server answers are stand-ins).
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

test("Fix 913: VAT cards before and after a finished period", { timeout: 120000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-vat-cards-"));
  const entry = path.join(tmp, "entry.tsx");
  fs.writeFileSync(entry, `import React from 'react';import {createRoot} from 'react-dom/client';import {DashboardVatQuarter} from ${src("components/dashboard-vat-quarters.tsx")};
    const h=React.createElement;createRoot(document.getElementById('app')).render(h('div',{className:'grid gap-4 p-4 sm:grid-cols-2'},h('div',{id:'left'},h(DashboardVatQuarter,{side:'current',title:'Current Quart. VAT'})),h('div',{id:'right'},h(DashboardVatQuarter,{side:'previous',title:window.own||'Previous Quart. VAT'}))));`);
  const mocks = {
    "@tanstack/react-query": "import {useState,useEffect} from 'react';let all=new Set();export const useQuery=(o)=>{const [s,set]=useState({});const on=o.enabled!==false;useEffect(()=>{if(!on)return;const f=()=>Promise.resolve().then(o.queryFn).then(data=>set({data}),error=>set({error,isError:true}));f();all.add(f);return()=>all.delete(f);},[on]);return s;};export const useQueryClient=()=>({invalidateQueries:async()=>{await Promise.all([...all].map(f=>f()))}});",
    "@/lib/utils": "export const cn=(...a)=>a.filter(Boolean).join(' ');export const formatCurrency=n=>'AED '+Number(n).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});export const formatDate=d=>d;",
    "@/components/money": "import React from 'react';export const Money=({value})=>React.createElement('span',null,'AED '+Number(value).toLocaleString('en-US',{minimumFractionDigits:2}));",
    "@/lib/tax/uae-only": "export const uaeReportCurrency=()=>'AED';",
    "@/components/vat-submission-actions": "import React from 'react';export const VatSubmissionActions=({from})=>React.createElement('button',{type:'button'},'VAT submission '+from);",
    "@/lib/server/dashboard-tasks": `const p=(from,to,due,amount,x={})=>({from,to,due,key:from+'_'+to,amount,reportAmount:amount,submitted:null,posting:null,changedAfterSubmission:false,expired:to<'2026-12-25',overdue:due<'2026-12-25',reviewCount:0,registrationMissing:false,...x});
      const q3=p('2026-07-01','2026-09-30','2026-10-28',-121.5),q4=p('2026-10-01','2026-12-31','2027-01-28',17007.7),q1=p('2027-01-01','2027-03-31','2027-04-28',0);
      const config={auto:true,anchorFrom:'2026-10-01',months:3,currentFrom:'2026-10-01',currentTo:'2026-12-31',previousFrom:'2026-07-01',previousTo:'2026-09-30',dueDays:28,reminderDays:7,reminders:false,moveWhenPaid:true,dueOverrides:{}};
      const base={config,today:'2026-12-25',pending:[],canConfigure:true,canSubmit:true};
      const done={...q3,amount:0,overdue:false,changedAfterSubmission:Boolean(window.changed),submitted:{submittedAt:'2026-12-25T08:00:00Z',reference:'R1',amount:-121.5},posting:window.marker?null:{status:'VAT credit',filedNet:-121.5,due:0,paid:0,net:-121.5,adjustments:0,remaining:0,date:'2026-12-25'}};
      export const getDashboardVatQuarters=async()=>window.finished?{...base,current:q1,previous:q4,finished:done}:{...base,current:q4,previous:q3,finished:null,pending:[q3]};
      window.saved=[];export const saveDashboardVatPeriods=async({data})=>{window.saved.push(data);return data};export const markDashboardVatSubmitted=async({data})=>{(window.marks||=[]).push(data);return {ok:true}};`,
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
    const context = await browser.newContext({ viewport: { width: 800, height: 520 } });
    await context.route("http://sjmr.test/**", (r) => r.fulfill({ contentType: "text/html", body: `<!doctype html><style>${css}</style><div id="app"></div>` }));
    const open = async (vars, width = 800) => {
      const page = await context.newPage(); page.setDefaultTimeout(6000); await page.setViewportSize({ width, height: 520 }); page.errors = []; page.on("pageerror", (e) => page.errors.push(e.message));
      await page.goto("http://sjmr.test/"); await page.evaluate((v) => Object.assign(window, v), vars); await page.addScriptTag({ content: code }); await page.locator("#right h2").waitFor(); await page.locator("#right", { hasText: "Filing due" }).or(page.locator("#right", { hasText: "OVERDUE" })).first().waitFor();
      return page;
    };
    const text = (page, id) => page.locator(id).innerText();
    const shot = async (page, name) => { assert.deepEqual(page.errors, []); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name); await page.screenshot({ path: path.join(SHOTS, `fix913-${name}.png`) }); };
    // not finished: as before
    let page = await open({});
    assert.match(await text(page, "#left"), /CURRENT QUART\. VAT[\s\S]*17,007\.70[\s\S]*2026-10-01 → 2026-12-31\n/); assert.match(await text(page, "#right"), /PREVIOUS QUART\. VAT[\s\S]*-121\.50[\s\S]*OVERDUE since 2026-10-28/); assert.doesNotMatch(await text(page, "#right"), /Finished/);
    await shot(page, "before"); await page.close();
    // finished: both moved on, with names that are right, and nothing to submit yet
    page = await open({ finished: true });
    assert.match(await text(page, "#right"), /CURRENT QUART\. VAT[\s\S]*17,007\.70[\s\S]*2026-12-31 · running[\s\S]*Filing due 2027-01-28[\s\S]*Finished 2026-07-01 → 2026-09-30 · VAT credit/);
    assert.match(await text(page, "#left"), /NEXT QUART\. VAT[\s\S]*2027-01-01 → 2027-03-31 · not started[\s\S]*Filing due 2027-04-28/);
    assert.equal(await page.getByRole("button", { name: /VAT submission/ }).count(), 0); assert.equal(await page.getByRole("button", { name: /Reopen/ }).count(), 0);
    await shot(page, "after");
    await page.locator("#right").getByRole("button", { name: /settings/ }).click(); const dialog = page.getByRole("dialog");
    await dialog.getByText("is finished, so both cards moved on").waitFor(); await dialog.getByText("Previous: 2026-10-01 → 2026-12-31").waitFor();
    await dialog.getByLabel(/Move both cards/).click(); await dialog.getByText("Previous: 2026-07-01 → 2026-09-30").waitFor(); await dialog.getByRole("button", { name: "Save VAT period settings" }).click();
    await page.waitForFunction(() => window.saved[0]?.moveWhenPaid === false); await page.close();
    // a name of your own stays; a change of the finished period is shown; a tracked filing can be reopened
    page = await open({ finished: true, changed: true, marker: true, own: "VAT to file" }, 390);
    assert.match(await text(page, "#right"), /VAT TO FILE[\s\S]*Books changed after submission/); await page.getByRole("button", { name: /Reopen filing status/ }).click(); await page.getByText("2026-07-01 to 2026-09-30").waitFor();
    await page.getByRole("checkbox").check(); await page.getByRole("button", { name: "Reopen", exact: true }).click(); await page.waitForFunction(() => window.marks?.[0]?.periodKey === "2026-07-01_2026-09-30" && window.marks[0].reopen === true);
    await shot(page, "phone");
  } finally { await browser?.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
