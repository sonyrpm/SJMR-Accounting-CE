// Fix 941 in a real browser: the list search box, and the line that says where a searched word was found (desktop and phone).
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), require = createRequire(import.meta.url), SHOTS = process.env.SJMR_TEST_SCREENSHOTS || path.join(os.tmpdir(), "sjmr-test-shots");
const MOCKS = {
  "@/components/money": "import React from 'react';export const Money=({value})=>React.createElement('span',null,Number(value).toFixed(2));",
  "@/lib/use-app": "export const useApp=()=>({settings:null,staff:null,can:()=>true});",
};

test("Fix 941: the list says where the word was found", { timeout: 60000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix941-ui-")), entry = path.join(tmp, "entry.tsx"); let browser;
  const at = (p) => JSON.stringify(path.join(root, p));
  fs.writeFileSync(entry, `import React from 'react';import {createRoot} from 'react-dom/client';import {MasterList} from ${at("src/components/master-list.tsx")};import {DataList} from ${at("src/components/data-list.tsx")};import {partyFields,fieldsText,foundFields} from ${at("src/lib/list-search.ts")};
    const customers=[{id:'1',customer_code:'C001',name:'Falaj Works',phone1:'+971 50 123 4567',city:'Dibba',address:'Shed 14, Harbour Road',balance:1050},{id:'2',customer_code:'C002',name:'Hills Trading',phone1:'04 111 2222',city:'Dubai',address:'Al Quoz 3',balance:90}];
    const fieldsOf=c=>partyFields(c);
    const phone={name:c=>c.name,balance:c=>c.balance,line:c=>c.customer_code,owes:'OWES YOU',credit:'CREDIT',owingLabel:'To collect',noun:{one:'customer',many:'customers'},amount:c=>c.balance};
    const cols=[{key:'code',label:'Code',pt:68,plain:c=>c.customer_code,sort:c=>c.customer_code,render:c=>c.customer_code},{key:'name',label:'Name',flex:true,lock:true,pt:240,plain:c=>c.name,sort:c=>c.name,render:c=>c.name}];
    const docs=[{id:'i1',no:'INV-1',date:'2026-12-28',name:'Falaj Works',found:foundFields(window.docQuery,partyFields(customers[0]))}];
    const dcols=[{key:'invoice',label:'Invoice',pt:110,plain:d=>d.no,render:d=>d.no},{key:'name',label:'Customer',flex:true,pt:220,plain:d=>d.name,render:d=>d.name}];
    createRoot(document.getElementById('app')).render(<div className="space-y-6 p-4"><div id="master"><MasterList rows={customers} columns={cols} searchOf={c=>fieldsText(fieldsOf(c))} fieldsOf={fieldsOf} phone={phone} placeholder="Search name, code, city, address, phone" listId="fix941-m"/></div>
      <div id="docs"><DataList rows={docs} columns={dcols} sortKey="" sortDir="desc" onSort={()=>{}} listId="fix941-d" query={window.docQuery} searchOf={d=>d.no+' '+d.name} phone={{date:d=>d.date,title:d=>d.no,amount:()=>null,party:d=>d.name}}/></div></div>);`);
  try {
    const { rolldown } = await import(pathToFileURL(require.resolve("rolldown")).href), file = (p) => [`${p}.tsx`, `${p}.ts`].find((f) => fs.existsSync(f));
    const bundle = await rolldown({ input: entry, platform: "browser", cwd: root, logLevel: "silent", transform: { jsx: "react-jsx", define: { "process.env.NODE_ENV": '"test"' } }, plugins: [{ name: "fixture", resolveId(s) { if (s in MOCKS) return "\0f:" + s; if (s.startsWith("@/")) return file(path.join(root, "src", s.slice(2))); return /^react(-dom)?(\/|$)/.test(s) || s === "lucide-react" ? require.resolve(s) : null; }, load: (id) => (id.startsWith("\0f:") ? MOCKS[id.slice(3)] : null) }] });
    const code = (await bundle.generate({ format: "iife" })).output[0].code; await bundle.close();
    const { compile } = await import(pathToFileURL(require.resolve("@tailwindcss/node")).href), { Scanner } = require("@tailwindcss/oxide");
    const css = (await compile(fs.readFileSync(path.join(root, "src/styles.css"), "utf8"), { base: root, onDependency() {} })).build(new Scanner({ sources: [{ base: path.join(root, "src"), pattern: "**/*.{ts,tsx}", negated: false }] }).scan());
    fs.mkdirSync(SHOTS, { recursive: true }); browser = await chromium.launch();
    for (const width of [1100, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } }), errors = []; page.setDefaultTimeout(6000); page.on("pageerror", (e) => errors.push(e.message));
      await page.route("http://sjmr.test/", (r) => r.fulfill({ contentType: "text/html", body: `<!doctype html><html><style>${css}</style><body class="bg-bg text-fg"><div id="app"></div></body></html>` }));
      await page.goto("http://sjmr.test/"); await page.evaluate(() => { window.docQuery = "falaj harbour"; }); await page.addScriptTag({ content: code });
      const box = page.getByPlaceholder("Search name, code, city, address, phone"); await box.waitFor();
      const seen = async (id) => (await page.locator(`#${id}`).innerText()).replace(/\s+/g, " ");
      const notes = (id) => page.locator(`#${id} [data-found]:visible`).allInnerTexts();
      assert.deepEqual(await notes("master"), [], "nothing typed, nothing explained");
      for (const [q, want] of [["dibba", ["City: Dibba"]], ["harbour falaj", ["Address: Shed 14, Harbour Road"]], ["050 123 4567", ["Phone: +971 50 123 4567"]], ["c001", []]]) {
        await box.fill(q); await page.waitForFunction(() => !/Hills Trading/.test(document.querySelector("#master").innerText));
        assert.match(await seen("master"), /Falaj Works/, q); assert.deepEqual(await notes("master"), want, q);
        if (q === "dibba") await page.screenshot({ path: path.join(SHOTS, `fix941-${width}.png`) });
      }
      await box.fill("nowhere"); await page.waitForFunction(() => !/Falaj/.test(document.querySelector("#master").innerText));
      assert.deepEqual(await notes("docs"), ["Address: Shed 14, Harbour Road"], "the server's fields are shown in a document list, only for the word that is not on the screen");
      assert.doesNotMatch(await seen("docs"), /hidden column/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "fits the screen");
      assert.deepEqual(errors, []); await page.close();
    }
  } finally { await browser?.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
