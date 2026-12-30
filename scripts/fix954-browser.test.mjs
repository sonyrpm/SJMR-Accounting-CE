// Fix 954 in a real browser: the tax setup of a General company (patterns, one rate list, live example, review) and the short form at company creation.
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
const STUBS = {
  "@/lib/use-app": "export const useApp=()=>({staff:{role:window.role||'ADMIN'},settings:{},can:()=>true,refresh:async()=>{}});",
  "@/lib/server/ledger": "export const listAccounts=async()=>[{code:'6014',name:'Output VAT',type:'LIABILITY',reportGroup:'liability.current.tax'},{code:'6021',name:'Equipment loan',type:'LIABILITY',reportGroup:'liability.noncurrent.loans'},{code:'6100',name:'Output old levy',type:'LIABILITY',reportGroup:'liability.current.tax'}];",
  "@/lib/server/general-tax": `const log=(...a)=>{(window.calls||=[]).push(a)};export const getGeneralTax=async()=>window.state;
    export const saveGeneralTax=async a=>{log('save',a.data);const d=a.data;window.state={general:true,documents:window.state.documents,draft:'',value:d,rates:d.taxOn?d.rateList.map((r,i)=>({...r,id:r.id||'n'+i,rate:Number(r.pct),isDefault:i===0,isActive:r.active})):window.state.rates};return window.state};
    export const saveGeneralTaxDraft=async a=>{log('draft',a.data.draft);return{ok:true,draft:a.data.draft}};`,
};
const NONE = { general: true, documents: 13, draft: "", rates: [], value: { taxOn: false, taxName: "Tax", taxIdLabel: "Tax number", countryName: "None", countryCode: "ZZ" } };
const ON = { ...NONE, value: { ...NONE.value, taxOn: true, taxName: "VAT", taxIdLabel: "TIN", defaultRatePct: 16, inputRecovery: "yes" }, rates: [
  { id: "std", name: "VAT@16%", rate: 16, isDefault: true, isActive: true }, { id: "red", name: "Reduced", rate: 8, category: "reduced", isActive: true }, { id: "ex", name: "Exempt", rate: 0, isActive: true }, { id: "old", name: "VAT@14%", rate: 14, isActive: false }] };

test("Fix 954: the tax setup screen and the short form at company creation", { timeout: 120000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix954-ui-")), entry = path.join(tmp, "entry.tsx"), at = (p) => JSON.stringify(path.join(root, "src", p));
  fs.writeFileSync(entry, `import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {GeneralTaxCard} from ${at("components/general-tax-card.tsx")};import {GeneralTaxFields} from ${at("components/general-tax-fields.tsx")};
    const h=React.createElement;function New(){const[v,set]=useState('');window.json=v;return h(GeneralTaxFields,{value:v,onChange:set})}
    createRoot(document.getElementById('app')).render(h('div',{className:'mx-auto max-w-6xl p-4'},window.what==='new'?h(New):h(GeneralTaxCard,{onSaved(){window.saved=(window.saved||0)+1}})));`);
  const { rolldown } = await import(pathToFileURL(require.resolve("rolldown")).href);
  let browser;
  try {
    const file = (p) => [p, `${p}.tsx`, `${p}.ts`, path.join(p, "index.ts"), path.join(p, "index.tsx")].find((f) => fs.existsSync(f) && fs.statSync(f).isFile());
    const bundle = await rolldown({
      input: entry, platform: "browser", cwd: root, logLevel: "silent", transform: { jsx: "react-jsx", define: { "process.env.NODE_ENV": '"test"' } },
      plugins: [{ name: "fixture", resolveId(s) { if (s in STUBS) return "\0f:" + s; if (s.startsWith("@/")) return file(path.join(root, "src", s.slice(2))); return /^react(-dom)?(\/|$)/.test(s) ? require.resolve(s) : null; }, load(id) { return id.startsWith("\0f:") ? STUBS[id.slice(3)] : null; } }],
    });
    const code = (await bundle.generate({ format: "iife" })).output[0].code; await bundle.close();
    const { compile } = await import(pathToFileURL(require.resolve("@tailwindcss/node")).href), { Scanner } = require("@tailwindcss/oxide");
    const compiler = await compile(fs.readFileSync(path.join(root, "src/styles.css"), "utf8"), { base: root, onDependency() {} });
    const css = compiler.build(new Scanner({ sources: [{ base: path.join(root, "src"), pattern: "**/*.{ts,tsx}", negated: false }] }).scan());
    fs.mkdirSync(SHOTS, { recursive: true });
    browser = await chromium.launch({ headless: true });
    const open = async (vars, width = 1200, dark = false) => {
      const page = await browser.newPage({ viewport: { width, height: 900 } }); page.setDefaultTimeout(6000); page.errors = []; page.on("pageerror", (e) => page.errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") page.errors.push(m.text()); });
      await page.setContent(`<!doctype html><html${dark ? ' data-sjmr-dark="pc"' : ""}><style>${css}</style><div id="app"></div>`); await page.evaluate((v) => Object.assign(window, v), vars); await page.addScriptTag({ content: code }); return page;
    };
    const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `fix954-${name}.png`), fullPage: true });
    const done = async (page) => { assert.deepEqual(page.errors, []); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing beside the screen"); await page.close(); };
    const total = (page) => page.locator("[data-example-total]").innerText();

    // a company without tax: a pattern gives samples, the example follows every key, the review lists the changes
    let page = await open({ state: NONE });
    const pattern = (name) => page.getByRole("button", { name: new RegExp(`^${name}`) });
    await pattern("No tax").waitFor(); assert.equal(await pattern("No tax").getAttribute("aria-pressed"), "true"); assert.equal(await page.locator("[data-tax-bar]").count(), 0); assert.equal(await total(page), "200.00");
    await pattern("Tax and levies").click(); await page.locator("[data-sample-note]").waitFor();
    assert.equal(await total(page), "224.00", "Item A 120 at 15% + 2 levies of 2.5%, Item B 80 zero-rated"); await shot(page, "levies");
    const pct = page.getByLabel("Percent of rate 1"); await pct.fill("20"); assert.equal(await total(page), "230.00"); await pct.fill("120"); await page.getByText("Above 0, up to 100.").waitFor();
    await page.getByRole("button", { name: "Review and activate" }).click(); await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Percent of rate 1"); assert.equal(await page.getByRole("dialog").count(), 0, "a wrong box is shown first");
    await pct.fill("20"); await page.locator('[data-tax-section="adv"] summary').click();
    assert.deepEqual(await page.getByLabel(/^Health levy: tax on sales/).locator("option").allInnerTexts(), ["6022 · Output Health levy (new account)", "6014 · Output VAT", "6100 · Output old levy"], "6021 is a loan, so the next free account is offered"); await shot(page, "advanced");
    await page.getByRole("button", { name: "Review and activate" }).click(); const box = page.getByRole("dialog"); await box.waitFor(); const text = await box.innerText();
    for (const words of [/Tax: switched on/, /Rate on new lines: Standard 20%/, /New tax: Health levy 2\.5%, sales and purchases/, /13 saved documents keep their tax/, /Check the percentages with the tax office/]) assert.match(text, words); await shot(page, "review");
    await box.getByRole("button", { name: "Activate", exact: true }).click(); await page.getByText("Active. New documents use this tax setup.").waitFor(); assert.equal(await page.locator("[data-tax-bar]").count(), 0);
    const sent = await page.evaluate(() => window.calls[0][1]); assert.deepEqual([sent.defaultRatePct, sent.rateList.map((r) => r.pct), sent.extras.map((x) => [x.name, x.value, x.output]), await page.evaluate(() => window.saved)], [20, ["20", "0", "0"], [["Health levy", 2.5, "6022"], ["Education levy", 2.5, "6023"]], 1]);
    await done(page);

    // a company with rates: one list, a rate changed / added / removed / switched on, what you buy, kept for later, undo
    page = await open({ state: ON }); await page.getByLabel("Name of rate 1").waitFor();
    assert.equal(await page.locator("[data-sample-note]").count(), 0); assert.match(await page.locator("[data-rates-off]").innerText(), /VAT@14% 14%/); await shot(page, "rates");
    await pattern("Two taxes side by side").click(); assert.equal(await page.getByLabel("Name of rate 1").inputValue(), "VAT@16%", "own rates stay"); assert.match(await page.locator("[data-tax-bar]").innerText(), /1 change not active yet/);
    await page.getByRole("button", { name: "Undo changes" }).click(); await page.waitForFunction(() => !document.querySelector("[data-tax-bar]"));
    await page.getByRole("button", { name: "Remove rate Reduced" }).click(); await page.getByRole("button", { name: "Add a rate" }).click();
    await page.getByLabel("Name of rate 4").fill("Books"); await page.getByLabel("Percent of rate 4").fill("5"); await page.getByRole("button", { name: "Details of rate Books" }).click(); await page.getByRole("button", { name: "Use on new lines" }).click(); assert.equal(await page.getByLabel("Name of rate 1").inputValue(), "Books");
    await page.locator('[data-tax-section="buy"] summary').click(); await page.getByLabel("Tax on supplier bills").selectOption("partial"); await page.getByLabel("Part we claim back, %").fill("60"); await page.getByRole("checkbox", { name: /We sometimes work out the tax ourselves/ }).check();
    await page.getByRole("group", { name: "Example of" }).getByRole("button", { name: "You buy" }).click(); assert.match(await page.locator("[data-tax-example]").innerText(), /You claim 11\.28 back\. 7\.52 stays in the cost\./);
    await page.getByRole("button", { name: "Reverse charge" }).click(); assert.equal(await total(page), "200.00", "the supplier is owed the price only");
    await page.getByRole("button", { name: "Keep for later" }).click(); await page.getByText("It is not active: documents still use the active setup.").waitFor();
    await page.getByRole("button", { name: "Review and activate" }).click(); assert.deepEqual(await box2(page), ["Rate on new lines: VAT@16% 16% → Books 5%", "Rate removed: Reduced 8%", "Tax on supplier bills: Claimed back in full → 60% claimed back", "Reverse charge: allowed"]);
    await page.getByRole("button", { name: "Activate", exact: true }).click(); await page.getByText("Active. New documents use this tax setup.").waitFor();
    assert.deepEqual(await page.evaluate(() => { const [a, b] = window.calls.slice(-2); return [a[0], JSON.parse(a[1]).rateList.length, b[0], b[1].removedRates]; }), ["draft", 4, "save", ["red"]]); await done(page);

    // who may edit the tax settings but is no administrator changes the rates only
    page = await open({ state: ON, role: "ACCOUNTANT" }); await page.getByText("Only an administrator can change the tax setup.").waitFor(); assert.equal(await page.getByLabel("The tax is called").isDisabled(), true); assert.equal(await page.getByLabel("Percent of rate 1").isDisabled(), false); assert.equal(await pattern("No tax").isDisabled(), true); await done(page);

    // phone and dark: the example above the form, nothing beside the screen
    page = await open({ state: ON }, 390, true); await page.getByLabel("Name of rate 1").waitFor(); await pattern("Tax and levies").click();
    assert.ok((await page.locator("[data-tax-example]").boundingBox()).y < (await page.locator('[data-tax-section="basics"]').boundingBox()).y); await shot(page, "phone-dark"); await done(page);

    // company creation: only the pattern, two names and the usual rate; the figures start empty
    page = await open({ what: "new" }, 700); await page.getByLabel("Country of the company").waitFor(); assert.equal(await page.getByLabel("Usual rate %").count(), 0);
    await pattern("Two taxes side by side").click(); await page.getByLabel("Usual rate %").pressSequentially("0.5"); await page.getByLabel("Percent of tax 1").fill("7"); await shot(page, "new-company");
    const json = JSON.parse(await page.evaluate(() => window.json)); assert.deepEqual([json.taxOn, json.taxName, json.defaultRatePct, json.extras.map((x) => [x.name, x.value]), json.countryCode], [true, "GST", 0.5, [["Regional tax", 7]], "ZZ"]); await done(page);
  } finally { await browser?.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
const box2 = async (page) => { const box = page.getByRole("dialog"); await box.waitFor(); return box.locator("li").allInnerTexts(); };
