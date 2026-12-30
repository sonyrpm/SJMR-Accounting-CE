// CE Fix 5 in a real browser: long lists inside long lists (scroll, button, print command).
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), require = createRequire(import.meta.url);
const MOCKS = {
  "@/components/list-column-resize": "export const ListColumnGrip=()=>null;", "@/components/column-layout": "export const ColumnPicker=()=>null;export const useListColumns=()=>({});",
  "@/components/phone-list": "export const PhoneCards=()=>null;", "@/components/money": "export const Money=()=>null;",
};

test("CE Fix 5: long reports", { timeout: 60000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix925-ui-")), entry = path.join(tmp, "entry.tsx"); let browser;
  const at = (p) => JSON.stringify(path.join(root, p));
  fs.writeFileSync(entry, `import React from 'react';import {createRoot} from 'react-dom/client';import {LongRows,LongBlocks} from ${at("src/components/data-list.tsx")};
    const groups=Array.from({length:70},(_,g)=>({g,rows:Array.from({length:g===69?450:2},(_,i)=>g+'-'+i)}));
    createRoot(document.getElementById('app')).render(<div className="p-4"><div id="long"><LongBlocks rows={groups} noun="customers">{x=><table key={x.g}><tbody><LongRows rows={x.rows} colSpan={1}>{r=><tr key={r}><td className="py-2">{r}</td></tr>}</LongRows></tbody></table>}</LongBlocks></div></div>);`);
  try {
    const { rolldown } = await import(pathToFileURL(require.resolve("rolldown")).href), file = (p) => [`${p}.tsx`, `${p}.ts`].find((f) => fs.existsSync(f));
    const bundle = await rolldown({ input: entry, platform: "browser", cwd: root, logLevel: "silent", transform: { jsx: "react-jsx", define: { "process.env.NODE_ENV": '"test"' } }, plugins: [{ name: "fixture", resolveId(s) { if (s in MOCKS) return "\0f:" + s; if (s.startsWith("@/")) return file(path.join(root, "src", s.slice(2))); return /^react(-dom)?(\/|$)/.test(s) || s === "lucide-react" ? require.resolve(s) : null; }, load: (id) => (id.startsWith("\0f:") ? MOCKS[id.slice(3)] : null) }] });
    const code = (await bundle.generate({ format: "iife" })).output[0].code; await bundle.close();
    const { compile } = await import(pathToFileURL(require.resolve("@tailwindcss/node")).href), { Scanner } = require("@tailwindcss/oxide");
    const css = (await compile(fs.readFileSync(path.join(root, "src/styles.css"), "utf8"), { base: root, onDependency() {} })).build(new Scanner({ sources: [{ base: path.join(root, "src"), pattern: "**/*.{ts,tsx}", negated: false }] }).scan());
    browser = await chromium.launch();
    for (const [width, dark] of [[900, false], [390, true]]) {
      const page = await browser.newPage({ viewport: { width, height: 700 } }), errors = []; page.setDefaultTimeout(6000); page.on("pageerror", (e) => errors.push(e.message));
      await page.setContent(`<!doctype html><html${dark ? ' data-sjmr-dark="pc"' : ""}><style>${css}</style><body class="bg-bg text-fg"><div id="app"></div></body></html>`);
      await page.addScriptTag({ content: code }); await page.locator("#long table").first().waitFor();
      const rows = () => page.locator("#long tr:not([data-more-rows])").count(), more = page.locator("#long > div[data-more-rows]");
      assert.equal(await rows(), 60, "30 of 70 blocks"); assert.match(await more.innerText(), /Show 30 more of 40 customers/);
      await page.evaluate(() => window.dispatchEvent(new Event("beforeprint"))); assert.equal(await rows(), 69 * 2 + 450, "the print command draws every row, also of a block that was not there"); await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
      await page.waitForFunction(() => document.querySelectorAll("#long table").length === 30); await more.scrollIntoViewIfNeeded(); await page.waitForFunction(() => document.querySelectorAll("#long table").length >= 60);
      await page.locator("#long > div[data-more-rows]").scrollIntoViewIfNeeded(); await page.waitForFunction(() => document.querySelectorAll("#long table").length === 70); await page.locator("#long tr[data-more-rows]", { hasText: "Show 150 more of 150" }).waitFor();
      await page.evaluate(() => document.querySelector("#long tr[data-more-rows] button")?.click()); /* scrolling to the button may load the rows first and take it away */ await page.waitForFunction((n) => document.querySelectorAll("#long tr").length === n, 69 * 2 + 450); assert.deepEqual(errors, []); await page.close();
    }
  } finally { await browser?.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});
