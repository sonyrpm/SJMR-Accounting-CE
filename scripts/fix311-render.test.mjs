// Fix 311: "Widen number columns to fit big amounts" printed in a real browser on every layout (UAE and India GST).
import assert from "node:assert/strict";
import { BROWSER_SKIP } from "./browser-available.mjs";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { samplePrintDoc } from "../src/lib/invoice-theme.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const UAE = ["tally", "tally2", "zoho", "arabic", "newcw", "boxed", "newcw2", "newcw3", "newcw4", "banded", "formal"];
const GST = ["gst-sample1", "gst-professional", "gst-tally", "gst-zoho", "gst-sample2"];

function settingsFor(layout, fit, gap) {
  const india = layout.startsWith("gst-");
  const opts = { expandTable: true, colQty: true, colUnitPrice: true, colAmount: true, colVat: true, colTotalAmount: true };
  opts.fitNumbers = Boolean(fit);
  if (gap !== undefined) opts.numberGapPt = gap;
  return {
    company_name: "Developer Sandbox Trading LLC",
    address: "Office 101, Demo Tower, Business Bay, Dubai",
    currency: india ? "INR" : "AED",
    tax_regime: india ? "IN" : "AE_VAT",
    invoice_design: layout,
    invoice_lang: "both",
    invoice_text_size: "small",
    invoice_print_opts: JSON.stringify(opts),
  };
}

function docWith(item) {
  const base = samplePrintDoc();
  const vat = Math.round(item.amount * 0.05 * 100) / 100;
  return { ...base, no: "FZ-INV/2026/0044", subtotal: item.amount, discount: 0, vatAmount: vat, totalAmount: item.amount + vat, roundOffAmount: 0, taxLines: undefined, items: [{ description: "Annual Support Plan", unit: "Nos", vatRate: 5, ...item, vatAmount: vat }] };
}

const SMALL = docWith({ quantity: 2, unitPrice: 300, amount: 600 });
const BIG = docWith({ quantity: 1000, unitPrice: 99999, amount: 99999000 });
// Corporate prints the currency mark in every figure column: 10 million a line.
const CORPORATE_BIG = docWith({ quantity: 1000, unitPrice: 9999, amount: 9999000 });
const UAE_HUGE = docWith({ quantity: 10000, unitPrice: 99999, amount: 999990000 });
const HUGE = docWith({ quantity: 100000, unitPrice: 999999, amount: 99999900000 });
// Professional has five figure columns; its Description cannot give up as much, so it is tested with 10 crore lines.
// Fix 314: item rows now carry the currency mark (Settings > Currency), so Professional reaches its Description floor near 10 crore a line: test about 1 crore.
const LARGE = docWith({ quantity: 1000, unitPrice: 9999, amount: 9999000 });

test("every layout: tick off or small amounts = byte-identical print; big amounts with the tick = no figure crosses its column line", { skip: BROWSER_SKIP }, async (t) => {
  const { rolldown } = await import("rolldown");
  const { chromium } = await import("playwright");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const dir = mkdtempSync(join(ROOT, ".fix311-render-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bundle = await rolldown({
    plugins: [{
      name: "raw-css",
      resolveId(source, importer) { if (source.endsWith(".css") || source.endsWith(".css?raw")) return join(dirname(importer), source); },
      load(id) {
        if (id.endsWith(".css")) return { code: "", moduleType: "js" };
        if (id.endsWith(".css?raw")) return { code: `export default ${JSON.stringify(readFileSync(id.slice(0, -4), "utf8"))}`, moduleType: "js" };
      },
    }],
    input: join(ROOT, "src/components/print-sheet.tsx"),
    platform: "node",
    resolve: { alias: { "@": join(ROOT, "src") } },
    external: ["react", "react/jsx-runtime"],
    logLevel: "silent",
  });
  const output = join(dir, "sheet.mjs");
  await bundle.write({ file: output, format: "esm" });
  await bundle.close();
  const { PrintSheet } = await import(pathToFileURL(output).href);
  const render = (layout, doc, fit, gap) => renderToStaticMarkup(createElement(PrintSheet, { kind: "invoice", settings: settingsFor(layout, fit, gap), doc }));


  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 1600 } });
  const css = readFileSync(join(ROOT, "src/styles.css"), "utf8").replace(/@import "tailwindcss";/, " ").replace("@theme {", ":root {");
  const gstCss = readFileSync(join(ROOT, "src/components/print/gst/gst-sheet.css"), "utf8");
  await page.emulateMedia({ media: "print" });
  const pageHtml = (html) => `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style><style>${gstCss}</style></head><body>${html}</body></html>`;
  // FIX311_DUMP=<folder> keeps the big-amount pages (tick off / on) for a check in another browser or in Electron.
  const dump = process.env.FIX311_DUMP || "";
  const overflowing = async (html) => {
    await page.setContent(pageHtml(html));
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate(() => {
      const bad = [];
      for (const td of document.querySelectorAll("table td")) {
        const text = (td.textContent || "").trim();
        if (!/[0-9]/.test(text) || !/^[^A-Za-z]*[0-9][0-9,.\s()%-]*[A-Za-z ]{0,4}$/.test(text.replace(/[⃃₹]/g, ""))) continue;
        const range = document.createRange();
        range.selectNodeContents(td);
        const r = range.getBoundingClientRect();
        const c = td.getBoundingClientRect();
        if (r.width > 0 && (r.right > c.right + 0.5 || r.left < c.left - 0.5)) { const cs = getComputedStyle(td); bad.push(`${text} (${Math.round(r.width)}px in ${Math.round(c.width)}px ${cs.fontSize} ${cs.fontWeight} ${cs.fontFamily})`); }
      }
      const pages = [...document.querySelectorAll(".invoice-a4, .g-frame")].map((e) => ({ w: e.scrollWidth, cw: e.clientWidth }));
      return { bad, wide: pages.filter((p) => p.w > p.cw + 2).length };
    });
  };

  const report = [];
  for (const layout of [...UAE, ...GST]) {
    const doc = layout === "gst-professional" ? LARGE : layout === "zoho" ? CORPORATE_BIG : layout.startsWith("gst-") ? HUGE : BIG;
    const before = await overflowing(render(layout, doc, false));
    const after = await overflowing(render(layout, doc, true));
    if (dump) {
      writeFileSync(join(dump, `${layout}-off.html`), pageHtml(render(layout, doc, false)));
      writeFileSync(join(dump, `${layout}-on.html`), pageHtml(render(layout, doc, true)));
    }
    report.push(`${layout}: off ${before.bad.length} over, on ${after.bad.length} over`);
    assert.deepEqual(after.bad, [], `${layout}: figures still cross their column line with the tick on: ${after.bad.join(" | ")}`);
    assert.equal(after.wide, 0, `${layout}: the page got wider than A4`);
    // a bigger gap is honoured and still fits
    const gap6 = await overflowing(render(layout, doc, true, 6));
    assert.deepEqual(gap6.bad, [], `${layout}: gap 6 pt`);
  }
  // more than the room: Description stops at its minimum, the page never gets wider
  for (const [layout, doc] of [["gst-professional", HUGE], ["zoho", UAE_HUGE]]) {
    const over = await overflowing(render(layout, doc, true));
    assert.equal(over.wide, 0, `${layout} with very big figures: the page got wider than A4`);
  }
  // the gap is the real space between a figure and its column line: 0 and 6 pt must print differently
  const space = async (html) => {
    await page.setContent(pageHtml(html));
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate(() => {
      const td = [...document.querySelectorAll("table td")].find((c) => /^[^A-Za-z]*[0-9][0-9,.]*\.[0-9]{2}$/.test((c.textContent || "").trim().replace(/[⃃₹\s]/g, "")) && getComputedStyle(c).textAlign === "right");
      if (!td) return null;
      const range = document.createRange();
      range.selectNodeContents(td);
      return td.getBoundingClientRect().right - range.getBoundingClientRect().right;
    });
  };
  for (const layout of ["tally", "zoho", "newcw", "gst-sample1", "gst-professional", "gst-tally", "gst-zoho"]) {
    const g0 = await space(render(layout, SMALL, true, 0));
    const g6 = await space(render(layout, SMALL, true, 6));
    assert.ok(g0 != null && g6 != null, `${layout}: no figure cell found`);
    report.push(`${layout}: space to line ${g0.toFixed(1)}px at 0 pt, ${g6.toFixed(1)}px at 6 pt`);
    assert.ok(g6 - g0 > 6, `${layout}: gap 6 pt must give clearly more space than 0 pt (${g0} vs ${g6})`);
    assert.ok(g0 < 2, `${layout}: gap 0 pt must put the figure at the line (${g0})`);
  }
  // text columns too: the description starts that far from its left line
  const textSpace = async (html) => {
    await page.setContent(pageHtml(html));
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate(() => {
      const td = [...document.querySelectorAll("table td")].find((c) => (c.textContent || "").includes("Annual Support Plan"));
      if (!td) return null;
      const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
      let first = null;
      for (let n = w.nextNode(); n; n = w.nextNode()) if (n.textContent.includes("Annual")) { first = n; break; }
      const range = document.createRange();
      range.selectNodeContents(first);
      return range.getBoundingClientRect().left - td.getBoundingClientRect().left;
    });
  };
  for (const layout of ["tally", "zoho", "newcw", "gst-sample1", "gst-professional", "gst-tally", "gst-zoho"]) {
    const t0 = await textSpace(render(layout, SMALL, true, 0));
    const t6 = await textSpace(render(layout, SMALL, true, 6));
    assert.ok(t0 != null && t6 != null, `${layout}: no description cell found`);
    report.push(`${layout}: description from left line ${t0.toFixed(1)}px at 0 pt, ${t6.toFixed(1)}px at 6 pt`);
    assert.ok(t6 - t0 > 6, `${layout}: gap 6 pt must move the description away from its left line (${t0} vs ${t6})`);
  }
  // Fix 312b: with a space chosen the figure column shrinks, so the space BEFORE the mark is small too; headings still fit
  const leftSpace = async (html) => {
    await page.setContent(pageHtml(html));
    await page.evaluate(() => document.fonts.ready);
    return page.evaluate(() => {
      const table = document.querySelector(".invoice-a4-table, .g-body");
      const row = table && table.querySelector("tbody tr");
      if (!row) return null;
      const cells = [...row.children];
      let worst = 0;
      let sum = 0;
      for (const td of cells) {
        const text = (td.textContent || "").replace(/[^0-9.,]/g, "");
        if (!/[0-9]\.[0-9]{2}$/.test(text) || getComputedStyle(td).textAlign !== "right") continue;
        const range = document.createRange();
        range.selectNodeContents(td);
        worst = Math.max(worst, range.getBoundingClientRect().left - td.getBoundingClientRect().left);
        sum += td.getBoundingClientRect().width;
      }
      const heads = [...table.querySelectorAll("thead th")].filter((th) => th.scrollWidth > th.clientWidth + 1).map((th) => th.textContent);
      return { worst, sum, heads };
    });
  };
  for (const layout of [...UAE, ...GST]) {
    const plain = await leftSpace(render(layout, SMALL, true));
    const plainOff = await leftSpace(render(layout, SMALL, false));
    assert.ok(plain.sum < plainOff.sum, `${layout}: with the tick on the figure columns fit their biggest figure (narrower) even without a space typed`);
    assert.deepEqual(plain.heads, [], `${layout}: a column heading no longer fits (layout spacing)`);
    const tight = await leftSpace(render(layout, SMALL, true, 2));
    if (dump) {
      writeFileSync(join(dump, `${layout}-small-space-none.html`), pageHtml(render(layout, SMALL, true)));
      writeFileSync(join(dump, `${layout}-small-space-2.html`), pageHtml(render(layout, SMALL, true, 2)));
    }
    report.push(`${layout}: widest space before a figure ${plain.worst.toFixed(1)}px (layout spacing), ${tight.worst.toFixed(1)}px at 2 pt`);
    if (!layout.startsWith("gst-")) assert.ok(tight.worst < 40, `${layout}: a lot of space is still wasted before a figure (${tight.worst}px)`);
    assert.deepEqual(tight.heads, [], `${layout}: a column heading no longer fits`);
  }
  t.diagnostic(report.join("\n"));
});
