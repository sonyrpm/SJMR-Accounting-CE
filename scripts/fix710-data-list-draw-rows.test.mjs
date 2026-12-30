// Fix 710: the long lists (MasterList: Customers, Vendors, Items; DataList: the document lists) draw the first 300 table rows,
// then more as the list is scrolled, with a "Show more" button as well, and every row before printing.
// Search, sort, counts, totals and selection still use every row.
import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rolldown } from "rolldown";
import { chromium } from "playwright";
import test from "node:test";

const list = readFileSync("src/components/data-list.tsx", "utf8");
const master = readFileSync("src/components/master-list.tsx", "utf8");

test("the shared hook draws rows in steps of 300, all before printing, and starts again on a new search", () => {
  assert.match(list, /Fix 710/);
  assert.match(list, /export const DRAW_STEP = 300;/);
  assert.match(list, /export function useDrawRows<T>\(rows: T\[\], resetKey: unknown, step = DRAW_STEP\)/);
  assert.match(list, /const drawn = !printing && rows\.length > drawLimit \? rows\.slice\(0, drawLimit\) : rows;/);
  assert.match(list, /useEffect\(\(\) => setDrawLimit\(\(cur\) => Math\.min\(cur, step\)\), \[resetKey, step\]\);/);
  assert.match(list, /window\.addEventListener\("beforeprint", all\)/);
  assert.match(list, /flushSync\(\(\) => setPrinting\(true\)\)/);
  assert.match(list, /new IntersectionObserver\(/);
  assert.match(list, /<button type="button" className="text-primary" onClick=\{showMore\}>/);
  assert.match(list, /data-more-rows=\{moreRows\}/);
});

test("DataList draws the drawn rows; the phone cards and empty message still use every row", () => {
  assert.match(list, /const \{ drawn, moreRows, showMore, setSentinel \} = useDrawRows\(rows, query\);/);
  assert.match(list, /\{drawn\.map\(\(row, index\) => \{/);
  assert.doesNotMatch(list, /\{rows\.map\(\(row\) => \{/);
  assert.match(list, /<PhoneCards rows=\{rows\}/);
  assert.match(list, /<MoreRows moreRows=\{moreRows\} colSpan=\{shown\.length \|\| 1\}/);
});

test("MasterList draws the drawn rows; search, count line and selection still use the whole view", () => {
  assert.match(master, /import \{ MoreRows, useDrawRows, useListSort \} from "@\/components\/data-list";/);
  assert.match(master, /const \{ drawn, moreRows, showMore, setSentinel \} = useDrawRows\(view, q\); \/\/ Fix 710/);
  assert.match(master, /\{drawn\.map\(\(row, index\) => \{/);
  assert.doesNotMatch(master, /\{view\.map\(\(row\) => \{/);
  assert.match(master, /\{view\.length\} of \{rows\.length\}</);
  assert.match(master, /<MoreRows moreRows=\{moreRows\}/);
});

test("a browser print snapshot sees every row synchronously and the screen limit returns after printing", { skip: BROWSER_SKIP }, async () => {
  const hook = list.slice(list.indexOf("export const DRAW_STEP"), list.indexOf("export function DataList"));
  const source = [
    'import { startTransition, useEffect, useState } from "react";',
    'import { createRoot } from "react-dom/client";',
    'import { flushSync } from "react-dom";',
    hook,
    'const rows = Array.from({ length: 601 }, (_, i) => i + 1); window.seen = [];',
    'window.requestIdleCallback = (fn) => setTimeout(fn, 50); window.cancelIdleCallback = (id) => clearTimeout(id);',
    'function Preview() { const { drawn } = useDrawRows(rows, "");',
    'useEffect(() => { window.seen.push(drawn.length); }, [drawn.length]);',
    'return <table><tbody>{drawn.map(i => <tr key={i}><td>Row {i}</td></tr>)}</tbody></table>; }',
    'createRoot(document.getElementById("root")).render(<Preview />);',
  ].join("\n");
  const folder = mkdtempSync(join(tmpdir(), "sjmr-list-print-"));
  const filepath = join(folder, "entry.tsx");
  const require = createRequire(import.meta.url);
  let browser;
  try {
    writeFileSync(filepath, source);
    const bundle = await rolldown({
      input: filepath, platform: "browser", transform: { jsx: "react-jsx" },
      plugins: [{ name: "react-from-app", resolveId(id) {
        if (/^(react|react-dom)(\/|$)/.test(id)) return require.resolve(id);
      } }],
    });
    const bundled = await bundle.generate({ format: "iife" });
    await bundle.close();
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.setContent('<main id="root"></main>');
    await page.addScriptTag({ content: bundled.output[0].code });
    await page.getByText("Row 300", { exact: true }).waitFor();
    assert.equal(await page.locator("tr").count(), 300);
    assert.deepEqual(await page.evaluate(() => window.seen), [60, 300], "Fix 955: a screenful first, the rest right after");
    assert.equal(await page.evaluate(() => {
      window.dispatchEvent(new Event("beforeprint"));
      return document.querySelectorAll("tr").length;
    }), 601);
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
    await page.waitForFunction(() => document.querySelectorAll("tr").length === 300);
  } finally {
    await browser?.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
