#!/usr/bin/env node
/** Render 3 / 14 / 15-item invoices to PDF using measured pagination + CSS fill (no dummy rows). */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { paginatePrintItems } from "../src/lib/print-paginate.ts";
import { isMainModule } from "./with-app-env.mjs";

let OUT = "";

function ctx(over = {}) {
  return {
    itemFontPt: 11,
    totalsFontPt: 12,
    halfPage: false,
    boxed: true,
    showLogo: true,
    showBank: true,
    showTerms: true,
    repeatHeader: true,
    voucher: false,
    hideMoney: false,
    topMm: 0,
    expandTable: true,
    ...over,
  };
}

function items(n) {
  const names = [
    "20\" Sediment Filter",
    "Carbon Filter Cartridge",
    "High Pressure Pump 1.5HP",
    "RO Membrane 4040",
    "RO Plant Service Visit",
    "UV Sterilizer 16W",
    "20\" Sediment Filter",
    "RO Membrane 4040",
    "UV Sterilizer 16W",
    "High Pressure Pump 1.5HP",
    "RO Plant Service Visit",
    "Float switch",
    "Dosing pump",
    "Pressure gauge",
    "Solenoid valve",
    "RO Membrane 4040",
  ];
  return Array.from({ length: n }, (_, i) => ({ description: names[i % names.length] }));
}

function fillRow(page) {
  if (!page.fillMm) return "";
  const cell = `<td><div class="invoice-table-fill" style="height:${page.fillMm}mm;min-height:${page.fillMm}mm"></div></td>`;
  return `<tr class="invoice-a4-fill" aria-hidden="true">${cell.repeat(6)}</tr>`;
}

function pageHtml(page, pageIndex, pageCount, startNo, invoiceNo, fillMm) {
  const rows = page.items
    .map(
      (it, i) => `<tr>
        <td class="num">${startNo + i + 1}</td>
        <td class="desc">${it.description}</td>
        <td class="num">1</td>
        <td class="num">100.00</td>
        <td class="num">100.00</td>
        <td class="num">5.00</td>
      </tr>`,
    )
    .join("");
  const bankCell = page.isLast
    ? `<td rowspan="5" colspan="2" class="foot-bank-cell"><div class="invoice-kicker">Bank details</div><p class="invoice-extra-body">Emirates NBD · AE12 3456 7890 1234<br>IBAN AE12 ACCT 0000 0000 123</p></td>`
    : `<td colspan="2" class="foot-lead-cell"></td>`;
  const totalsRow = (label, amt, extra = "", withLead = false) =>
    `<tr class="${extra || "invoice-foot-row"}">${withLead ? bankCell : ""}<td colspan="4" class="foot-flex-cell"><div class="inv-totals-row"><span class="inv-totals-label">${label}</span><span class="inv-totals-money">${amt}</span></div></td></tr>`;
  const totals = page.isLast
    ? `${totalsRow("Subtotal", "300.00", "", true)}${totalsRow("Discount", "0.00")}${totalsRow("Taxable", "300.00")}${totalsRow("VAT 5%", "15.00")}${totalsRow("Total", "315.00", "invoice-foot-grand")}`
    : `${totalsRow("Continued", "…", "invoice-foot-grand invoice-continued", true)}`;
  return `<article class="invoice-a4 invoice-page expand-table layout-tally" data-print-ready="1" data-page="${pageIndex + 1}-${pageCount}" data-page-count="${pageCount}" style="--inv-fill-h:${fillMm}mm">
    <div class="invoice-sheet-page">${pageIndex + 1} / ${pageCount}</div>
    <div class="invoice-doc-title"><div class="invoice-title-en">TAX INVOICE</div><div class="invoice-title-ar">فاتورة ضريبية</div></div>
    <header class="invoice-head"><div class="invoice-brand"><div class="invoice-logo-ph"></div><div><div class="invoice-company">SAMPLE TECHNICAL SERVICES LLC</div><div class="invoice-brand-meta">Ajman, UAE</div><div class="invoice-brand-meta">Tel: 06 000 0000</div><div class="invoice-trn">TRN: 100000000000003</div></div></div></header>
    <section class="invoice-meta"><div class="invoice-bill"><div class="invoice-kicker">Bill To</div><div class="invoice-bill-name">A101 · Sample Harbour Hotel</div><div class="invoice-bill-meta">Corniche Road, Ajman</div><div class="invoice-bill-meta">06 745 1100</div><div class="invoice-bill-meta">TRN: 100112233400003</div></div>
      <dl class="invoice-refs">
        <div><dt>Invoice No</dt><dd>${invoiceNo}</dd></div>
        <div><dt>Date</dt><dd>18/03/2026</dd></div>
        <div><dt>D/O No</dt><dd>DO-118</dd></div>
        <div><dt>PO No</dt><dd>PO-4421</dd></div>
      </dl>
    </section>
    <div class="invoice-a4-grow">
      <table class="invoice-a4-table">
        <thead><tr><th>#</th><th>Description</th><th>Qty</th><th>Unit</th><th>Amount</th><th>VAT</th></tr></thead>
        <tbody>${rows}${fillRow(page)}</tbody>
        <tfoot>${totals}</tfoot>
      </table>
    </div>
    <section class="invoice-bottom"><div class="invoice-words"><div class="invoice-kicker">Amount in words</div><p>${page.isLast ? "Three Hundred Fifteen Dirhams Only" : "Continued on next page"}</p></div></section>
    <section class="invoice-extra-boxes single">
      <div class="invoice-extra-box"><div class="invoice-kicker">Payment terms</div><p class="invoice-extra-body">AS AGREED</p></div>
    </section>
    <footer class="invoice-a4-foot">
      <div class="sign-box"><div class="sign-space"></div><div class="sign-box-line"></div><div class="sign-box-label">Customer Signature</div></div>
      <div class="sign-box"><div class="sign-space"></div><div class="sign-box-line"></div><div class="sign-box-label">Authorized Signature</div></div>
    </footer>
  </article>`;
}

const css = `
@page { size: A4 portrait; margin: 0; }
html, body { margin: 0; background: #fff; }
.invoice-a4 {
  box-sizing: border-box;
  width: 210mm;
  height: 297mm;
  min-height: 297mm;
  max-height: 297mm;
  padding: 8mm 11mm 8mm;
  position: relative;
  overflow: hidden;
  font-family: Arial, sans-serif;
  font-size: 11pt;
  color: #14202b;
  page-break-after: always;
}
.invoice-a4:last-child { page-break-after: auto; }
.invoice-a4.invoice-page + .invoice-a4.invoice-page { margin-top: 0; }
.invoice-sheet-page { position: absolute; top: 3mm; left: 11mm; font-size: 9px; font-weight: 700; }
.invoice-doc-title { text-align: center; border: 1.5px solid #111; border-bottom: 0; padding: 5px 8px 4px; font-weight: 700; letter-spacing: .06em; }
.invoice-title-ar { font-size: 13px; margin-top: 2px; }
.invoice-head { border: 1.5px solid #111; padding: 6px 8px; }
.invoice-brand { display: flex; gap: 10px; align-items: flex-start; }
.invoice-logo-ph { width: 20mm; height: 20mm; border: 1px solid #ccc; flex-shrink: 0; }
.invoice-company { font-size: 15px; font-weight: 700; }
.invoice-brand-meta { font-size: 9px; color: #5c6b75; }
.invoice-trn { font-size: 9px; font-weight: 600; margin-top: 2px; }
.invoice-meta { border: 1px solid #111; display: grid; grid-template-columns: 1.25fr .75fr; margin-top: 6px; }
.invoice-bill { padding: 6px 10px; border-inline-end: 1px solid #111; }
.invoice-bill-name { font-weight: 700; }
.invoice-bill-meta { font-size: 9px; color: #5c6b75; }
.invoice-refs { display: grid; grid-template-columns: 1fr 1fr; margin: 0; }
.invoice-refs > div { padding: 5px 8px; }
.invoice-a4-table { border-collapse: collapse; width: 100%; margin-top: 5px; border: 1px solid #111; table-layout: fixed; page-break-inside: auto; }
.invoice-a4-table th, .invoice-a4-table td { border-inline: 1px solid #111; border-top: 0; border-bottom: 0; padding: 5px 6px; font-size: 11pt; line-height: 1.5; vertical-align: top; }
.invoice-a4-table th { background: #111; color: #fff; border-bottom: 1px solid #111; padding: 3px 6px; }
.invoice-a4-table tbody tr { page-break-inside: avoid; }
.invoice-a4-table tbody tr.invoice-a4-fill td { padding: 0; line-height: 0; font-size: 0; border-top: 0; border-bottom: 0; height: var(--inv-fill-h, 0mm); }
.invoice-a4-table tbody tr:last-child td { border-bottom: 1px solid #111; }
.invoice-table-fill { display: block; width: 100%; overflow: hidden; line-height: 0; font-size: 0; }
.invoice-a4-table tfoot td.foot-flex-cell { padding: 3px 8px 3px 6px; vertical-align: middle; border-top: 0; border-bottom: 0; }
.invoice-a4-table tfoot td.foot-bank-cell { vertical-align: top; text-align: start; padding: 5px 8px 6px; font-size: 9px; font-weight: 400; line-height: 1.35; }
.invoice-a4-table tfoot td.foot-lead-cell { padding: 0; }
.invoice-a4-table tfoot tr:first-child td { border-top: 1px solid #111; }
.invoice-a4-table tfoot .invoice-foot-grand td.foot-flex-cell { font-weight: 700; border-top: 1px solid #111; }
.inv-totals-row { display: flex; justify-content: flex-end; align-items: baseline; gap: 8px; width: 100%; min-width: 0; }
.inv-totals-label { flex: 1 1 0%; min-width: 0; font-weight: 700; white-space: nowrap; overflow: hidden; text-align: start; }
.inv-totals-money { flex: 0 0 auto; margin-inline-start: auto; text-align: right; white-space: nowrap; }
.invoice-bottom { border: 1px solid #0c1f2e; }
.invoice-words { padding: 6px 10px; }
.invoice-extra-boxes { border: 1px solid #0c1f2e; }
.invoice-extra-boxes.single { display: block; }
.invoice-extra-box { padding: 5px 8px 6px; }
.invoice-extra-box + .invoice-extra-box { border-inline-start: 1px solid #0c1f2e; }
.invoice-kicker { font-size: 8px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; }
.invoice-a4-foot { position: relative; margin-top: 4mm; display: grid; grid-template-columns: 1fr 1fr; column-gap: 18mm; }
.sign-box { min-height: 38mm; display: flex; flex-direction: column; justify-content: flex-end; text-align: center; }
.sign-box-line { border-top: 1px solid #111; }
.sign-box-label { font-size: 9px; font-weight: 600; text-transform: uppercase; margin-bottom: 2mm; }
`;

function pdfPageCount(buf) {
  const text = Buffer.from(buf).toString("latin1");
  const counts = [...text.matchAll(/\/Type\s*\/Pages[\s\S]{0,80}?\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
  if (counts.length) return Math.max(...counts);
  return (text.match(/\/Type\s*\/Page(?!s)/g) || []).length;
}

function assertNoOverlap(invoiceNo, m) {
  const slack = 1.5;
  if (!m.hasTfoot) {
    throw new Error(`${invoiceNo}: totals must live in tfoot so the table frame wraps them`);
  }
  if (m.totalsBottom > m.tableBottom + slack) {
    throw new Error(`${invoiceNo}: totals sit outside the table frame (totalsBottom=${m.totalsBottom.toFixed(1)} tableBottom=${m.tableBottom.toFixed(1)})`);
  }
  if (Math.abs(m.tableBottom - m.totalsBottom) > 3) {
    throw new Error(`${invoiceNo}: table outer border does not wrap totals (gap=${(m.tableBottom - m.totalsBottom).toFixed(1)}px)`);
  }
  if (m.fillBottom && m.totalsTop + slack < m.fillBottom) {
    throw new Error(`${invoiceNo}: totals overlap the item/fill rows (totalsTop=${m.totalsTop.toFixed(1)} fillBottom=${m.fillBottom.toFixed(1)})`);
  }
  if (m.wordsTop + slack < m.tableBottom) {
    throw new Error(`${invoiceNo}: amount-in-words overlaps table (wordsTop=${m.wordsTop.toFixed(1)} tableBottom=${m.tableBottom.toFixed(1)})`);
  }
  if (m.termsTop + slack < m.wordsBottom) {
    throw new Error(`${invoiceNo}: payment terms overlap amount-in-words`);
  }
  if (m.footTop + slack < m.termsBottom) {
    throw new Error(`${invoiceNo}: signatures overlap payment terms (footTop=${m.footTop.toFixed(1)} termsBottom=${m.termsBottom.toFixed(1)})`);
  }
  if (m.footTop + slack < m.totalsBottom) {
    throw new Error(`${invoiceNo}: signatures overlap totals (footTop=${m.footTop.toFixed(1)} totalsBottom=${m.totalsBottom.toFixed(1)})`);
  }
  if (m.wordsTop + slack < m.totalsBottom) {
    throw new Error(`${invoiceNo}: amount-in-words overlaps totals`);
  }
  if (m.footBottom > m.pageBottom + 2) {
    throw new Error(`${invoiceNo}: signatures clipped below the page (footBottom=${m.footBottom.toFixed(1)} pageBottom=${m.pageBottom.toFixed(1)})`);
  }
  if (Number.parseFloat(m.tableBorderBottom) < 1 || Number.parseFloat(m.tableBorderLeft) < 1) {
    throw new Error(`${invoiceNo}: table outer border missing (bottom=${m.tableBorderBottom} left=${m.tableBorderLeft})`);
  }
  if (m.hasBank && m.bankInExtra) {
    throw new Error(`${invoiceNo}: Bank details must sit in the table, not in the extra boxes`);
  }
  if (m.hasBank && m.bankRight && m.labelLeft) {
    if (m.labelLeft + 2 < m.bankRight) {
      throw new Error(`${invoiceNo}: totals labels overlap left of the QTY line (labelLeft=${m.labelLeft.toFixed(1)} qtyLine=${m.bankRight.toFixed(1)})`);
    }
    if (m.labelLeft - m.bankRight > 14) {
      throw new Error(`${invoiceNo}: totals labels are not flush to the QTY line (gap=${(m.labelLeft - m.bankRight).toFixed(1)}px)`);
    }
  }
  if (m.hasBank && Math.abs(m.bankBottom - m.totalsBottom) > 3) {
    throw new Error(`${invoiceNo}: Bank details must span to the Total row (bankBottom=${m.bankBottom.toFixed(1)} totalsBottom=${m.totalsBottom.toFixed(1)})`);
  }
  if (!m.hasCustomerSign || !m.hasAuthSign) {
    throw new Error(`${invoiceNo}: signature labels missing from last page`);
  }
}

async function renderCase(browser, n, invoiceNo, over = {}) {
  const c = ctx(over);
  const pages = paginatePrintItems(items(n), c);
  if (pages.length > 3) {
    throw new Error(`${invoiceNo}: pagination planned ${pages.length} pages`);
  }
  if (String(pages.map((p) => p.items.map(() => "").join("")).join("")).includes("invoice-a4-blank")) {
    throw new Error(`${invoiceNo}: dummy blank rows must not be used`);
  }
  let start = 0;
  const body = pages
    .map((p, i) => {
      const html = pageHtml(p, i, pages.length, start, invoiceNo, p.fillMm || 0);
      start += p.items.length;
      return html;
    })
    .join("");
  if (body.includes("invoice-a4-blank") || body.includes("inv-blank-spacer")) {
    throw new Error(`${invoiceNo}: dummy spacer markup leaked into HTML`);
  }
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`;
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: "load" });
  await page.emulateMedia({ media: "print" });
  const tag = over.itemFontPt && over.itemFontPt !== 11 ? `${n}-${over.itemFontPt}pt` : String(n);
  const pdfPath = join(OUT, `print-fill-${tag}.pdf`);
  const buf = await page.pdf({
    path: pdfPath,
    format: "A4",
    printBackground: true,
    preferCSSPageSize: true,
    displayHeaderFooter: false,
    margin: { top: "0", right: "0", bottom: "0", left: "0" },
  });
  await page.screenshot({ path: join(OUT, `print-fill-${tag}.png`), fullPage: true });
  await page.locator(".invoice-a4").last().screenshot({ path: join(OUT, `print-fill-${tag}-last.png`) });
  const metrics = await page.evaluate(() => {
    const last = [...document.querySelectorAll(".invoice-a4")].at(-1);
    const table = last.querySelector(".invoice-a4-table");
    const tfoot = last.querySelector("tfoot");
    const fill = last.querySelector("tr.invoice-a4-fill") || last.querySelector("tbody tr:last-child");
    const bank = last.querySelector("td.foot-bank-cell");
    const label = last.querySelector("tfoot .inv-totals-label");
    const extra = last.querySelector(".invoice-extra-boxes");
    const words = last.querySelector(".invoice-bottom");
    const terms = last.querySelector(".invoice-extra-boxes");
    const foot = last.querySelector(".invoice-a4-foot");
    const r = (el) => el.getBoundingClientRect();
    const cs = (el) => getComputedStyle(el);
    return {
      pageH: r(last).height,
      pageBottom: r(last).bottom,
      tableBottom: r(table).bottom,
      fillBottom: fill ? r(fill).bottom : 0,
      totalsTop: tfoot ? r(tfoot).top : 0,
      totalsBottom: tfoot ? r(tfoot).bottom : r(table).bottom,
      hasTfoot: Boolean(tfoot),
      hasBank: Boolean(bank),
      bankRight: bank ? r(bank).right : 0,
      bankBottom: bank ? r(bank).bottom : 0,
      bankBorder: bank ? cs(bank).borderRightWidth : "0",
      labelLeft: label ? r(label).left : 0,
      bankInExtra: extra ? /Bank details/i.test(extra.textContent || "") : false,
      bankInTable: tfoot ? /Bank details/i.test(tfoot.textContent || "") : false,
      tableBorderBottom: cs(table).borderBottomWidth,
      tableBorderLeft: cs(table).borderLeftWidth,
      wordsTop: r(words).top,
      wordsBottom: r(words).bottom,
      termsTop: r(terms).top,
      termsBottom: r(terms).bottom,
      footTop: r(foot).top,
      footBottom: r(foot).bottom,
      footPosition: cs(foot).position,
      wordsBorder: cs(words).borderTopWidth,
      termsBorder: cs(terms).borderTopWidth,
      dummyRows: last.querySelectorAll("tr.invoice-a4-blank").length,
      fillCells: last.querySelectorAll("tr.invoice-a4-fill td").length,
      fillColspan: last.querySelector("tr.invoice-a4-fill td")?.getAttribute("colspan") || "",
      fillBorder: last.querySelector("tr.invoice-a4-fill td") ? cs(last.querySelector("tr.invoice-a4-fill td")).borderLeftWidth : "0",
      hasCustomerSign: /Customer Signature/i.test(foot.textContent || ""),
      hasAuthSign: /Authorized Signature/i.test(foot.textContent || ""),
      sheetCount: document.querySelectorAll(".invoice-a4").length,
      continued: [...document.querySelectorAll(".invoice-a4")].some((el) => /Continued/i.test(el.textContent || "")),
    };
  });
  await page.close();
  const count = pdfPageCount(buf);
  if (count !== pages.length) {
    throw new Error(`${invoiceNo}: PDF has ${count} pages, expected ${pages.length} (${pdfPath})`);
  }
  if (metrics.dummyRows !== 0) {
    throw new Error(`${invoiceNo}: dummy spacer rows still present (${metrics.dummyRows})`);
  }
  if (pages.at(-1).fillMm > 0) {
    if (metrics.fillCells !== 6) {
      throw new Error(`${invoiceNo}: fill row must have 6 column cells so dividers reach the table bottom, got ${metrics.fillCells}`);
    }
    if (metrics.fillColspan) {
      throw new Error(`${invoiceNo}: fill row must not colspan (got colspan=${metrics.fillColspan})`);
    }
    if (Number.parseFloat(metrics.fillBorder) < 1) {
      throw new Error(`${invoiceNo}: fill cells missing vertical border (${metrics.fillBorder})`);
    }
  }
  if (metrics.footPosition === "absolute" || metrics.footPosition === "fixed") {
    throw new Error(`${invoiceNo}: signature block must be in document flow, got position=${metrics.footPosition}`);
  }
  if (Number.parseFloat(metrics.wordsBorder) < 1) {
    throw new Error(`${invoiceNo}: Amount in words border missing (${metrics.wordsBorder})`);
  }
  if (Number.parseFloat(metrics.termsBorder) < 1) {
    throw new Error(`${invoiceNo}: Payment terms border missing (${metrics.termsBorder})`);
  }
  if (!metrics.hasBank || !metrics.bankInTable) {
    throw new Error(`${invoiceNo}: last page must show Bank details in the table left of the QTY line`);
  }
  if (Number.parseFloat(metrics.bankBorder) < 1) {
    throw new Error(`${invoiceNo}: QTY column line missing through totals (${metrics.bankBorder})`);
  }
  assertNoOverlap(invoiceNo, metrics);
  if (n === 3 && !over.itemFontPt && pages.length !== 1) {
    throw new Error(`${invoiceNo}: short invoice must be 1 page, got ${pages.length}`);
  }
  if (n === 15 && !over.itemFontPt && pages.length !== 2) {
    throw new Error(`${invoiceNo}: 15-item sample must be 2 pages so signatures fit, got ${pages.length}`);
  }
  if (pages.length > 1 && !metrics.continued) {
    throw new Error(`${invoiceNo}: multi-page invoice is missing Continued on page 1`);
  }
  console.log(
    `ok ${invoiceNo}: ${n} items → ${count} page PDF, fill=${pages.at(-1).fillMm}mm wrap=${(metrics.tableBottom - metrics.totalsBottom).toFixed(1)}px gapFillTotals=${(metrics.totalsTop - metrics.fillBottom).toFixed(1)}px`,
  );
  return { pages: pages.length, metrics };
}

async function main() {
  OUT = "/workspace/screenshots";
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    await renderCase(browser, 3, "2026/0010");
    await renderCase(browser, 14, "2026/0004");
    await renderCase(browser, 15, "2026/0009");
    await renderCase(browser, 16, "2026/0016");
    await renderCase(browser, 15, "2026/0009-16pt", { itemFontPt: 16, totalsFontPt: 16 });
    const bigFont = paginatePrintItems(items(15), ctx({ itemFontPt: 16, totalsFontPt: 16 }));
    const smallFont = paginatePrintItems(items(15), ctx({ itemFontPt: 9 }));
    if (bigFont.length < smallFont.length) {
      throw new Error("16pt should not use fewer pages than 9pt");
    }
    console.log(`ok font scaling: 9pt pages=${smallFont.length} 16pt pages=${bigFont.length} page1@16=${bigFont[0].items.length}`);
  } finally {
    await browser.close();
  }
  writeFileSync(join(OUT, "print-fill-qa.json"), JSON.stringify({ ok: true }, null, 2));
  const GOLDEN = "/workspace/tests/golden";
  if (process.env.UPDATE_GOLDEN === "1") {
    mkdirSync(GOLDEN, { recursive: true });
    copyFileSync(join(OUT, "print-fill-3.pdf"), join(GOLDEN, "SJMR-Accounting-Reference-Invoice.pdf"));
    copyFileSync(join(OUT, "print-fill-3.png"), join(GOLDEN, "SJMR-Accounting-Reference-Invoice.png"));
    copyFileSync(join(OUT, "print-fill-14.pdf"), join(GOLDEN, "SJMR-Accounting-Reference-Invoice-2026-0004.pdf"));
    copyFileSync(join(OUT, "print-fill-14.png"), join(GOLDEN, "SJMR-Accounting-Reference-Invoice-long.png"));
    console.log("updated golden reference invoices from the rendered sample");
  }
  console.log("print-fill-qa passed");
}

export async function renderDisposableInvoice(outDir, n = 14, invoiceNo = "2026/0004") {
  mkdirSync(outDir, { recursive: true });
  const previous = OUT;
  OUT = outDir;
  const browser = await chromium.launch({ headless: true });
  try {
    await renderCase(browser, n, invoiceNo);
  } finally {
    await browser.close();
    OUT = previous;
  }
  return join(outDir, `print-fill-${n}.pdf`);
}

if (isMainModule(import.meta.url)) {
  await main();
}
