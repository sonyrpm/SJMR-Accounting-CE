import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { asLayout, INVOICE_LAYOUTS, layoutNativeCols, parsePrintOpts } from "./invoice-theme.ts";
import { formatPcClock } from "./pc-time.ts";
import { itemLineWeight, newCwTotalsStart, paginatePrintItems, type PaginateCtx } from "./print-paginate.ts";

test("New CW is listed; VAT Theme 2 (boxed) is hidden but still valid for old settings", () => {
  const cw = INVOICE_LAYOUTS.find((l) => l.id === "newcw");
  assert.ok(cw);
  assert.equal(cw.label, "New CW");
  assert.equal(asLayout("newcw"), "newcw");
  const boxed = INVOICE_LAYOUTS.find((l) => l.id === "boxed");
  assert.equal(boxed?.hidden, true);
  assert.equal(asLayout("boxed"), "boxed");
  for (const id of ["tally", "tally2", "zoho"]) {
    assert.equal(INVOICE_LAYOUTS.find((l) => l.id === id)?.hidden, undefined, id);
  }
});

test("New CW keeps the SJMR columns and adds GROSS; other layouts unchanged", () => {
  assert.equal(layoutNativeCols("newcw").totalAmount, true);
  assert.equal(layoutNativeCols("tally2").totalAmount, true);
  assert.equal(layoutNativeCols("tally").totalAmount, false);
  assert.equal(layoutNativeCols("zoho").totalAmount, false);
});

test("Time and Website options default off and read back", () => {
  const off = parsePrintOpts("{}");
  assert.equal(Boolean(off.showTime), false);
  assert.equal(Boolean(off.showWebsite), false);
  const on = parsePrintOpts(JSON.stringify({ showTime: true, showWebsite: true }));
  assert.equal(on.showTime, true);
  assert.equal(on.showWebsite, true);
});

test("invoice time prints in the PC time zone", () => {
  assert.equal(formatPcClock("2026-03-18T07:08:00.000Z", "Asia/Dubai"), "11:08 AM");
  assert.equal(formatPcClock("", "Asia/Dubai"), "");
});

const ctx = (extra: Partial<PaginateCtx> = {}): PaginateCtx => ({
  itemFontPt: 10, totalsFontPt: 10, halfPage: false, boxed: true, showLogo: true, showBank: true,
  showTerms: false, repeatHeader: false, voucher: false, hideMoney: false, topMm: 0, expandTable: false,
  showWords: false, showColTotal: true, metaExtraMm: 14, inlineExtra: true, lastExtraMm: 16 + 9 + 7 * 3.9, ...extra,
});

const items = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ description: i % 2 ? "ANTISCALANT S888" : "EXAMPLEBRAND A35", extraDesc: i % 2 ? "FREE" : "" }));

test("New CW: extra text on the item line adds no row height", () => {
  assert.equal(itemLineWeight({ description: "A", extraDesc: "FREE" }, true), 1);
  assert.equal(itemLineWeight({ description: "A", extraDesc: "FREE" }, false), 2);
  assert.equal(itemLineWeight({ description: "x".repeat(70), extraDesc: "FREE" }, true), 2);
});

test("New CW: the 6-item sample fits one page; long invoices split with every item once", () => {
  assert.equal(paginatePrintItems(items(6), ctx()).length, 1);
  for (const n of [30, 60]) {
    for (const font of [8, 10, 14]) {
      const pages = paginatePrintItems(items(n), ctx({ itemFontPt: font, totalsFontPt: font, repeatHeader: true }));
      assert.ok(pages.length > 1, `${n}@${font}`);
      assert.equal(pages.reduce((s, p) => s + p.items.length, 0), n);
      assert.equal(pages.filter((p) => p.isLast).length, 1);
      assert.ok(pages.every((p) => p.showFullHeader));
    }
  }
  const small = paginatePrintItems(items(60), ctx({ itemFontPt: 8 })).length;
  const large = paginatePrintItems(items(60), ctx({ itemFontPt: 14 })).length;
  assert.ok(large > small, "bigger item font -> more pages");
});

test("print sheet wires New CW without touching other layouts", () => {
  const src = readFileSync(new URL("../components/print-sheet.tsx", import.meta.url), "utf8");
  assert.match(src, /const BOXED: InvoiceLayout\[\] = \["tally", "tally2", "boxed", "newcw", "newcw2", "newcw3", "newcw4"\]/);
  assert.match(src, /opts\.showTime === true/);
  assert.match(src, /opts\.showWebsite === true/);
  assert.match(src, /layout !== "zoho" && !newcw/);
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  // The New CW section ends where the next, unrelated block of the style sheet starts (later blocks are not invoice layouts).
  const start = css.indexOf("New CW layout (Fix 54)");
  const end = css.indexOf("/* Dialog viewport safety", start);
  const cw = css.slice(start, end > start ? end : undefined);
  assert.ok(cw.length > 100);
  for (const line of cw.split("\n")) {
    if (/^\s*\.[a-z]/.test(line) || /^\s*@media/.test(line)) assert.match(line, /layout-newcw|^\s*@media|^\s*\}/, line);
  }
});

test("Fix 57: New CW foot estimate — words/terms beside totals, bank box, signature", async () => {
  const { newCwFootMm } = await import("./print-paginate.ts");
  const base = { itemFontPt: 10, totalsFontPt: 11, totalsRows: 2, wordsChars: 62, termsChars: 10, bankLines: 5 };
  const a = newCwFootMm(base);
  assert.ok(a.last > 95 && a.last < 125, String(a.last));
  assert.ok(a.cont > 38 && a.cont < 55, String(a.cont)); // Fix 112: the signature box is 8 mm taller
  // no words, no terms: the totals rows decide the height
  assert.ok(newCwFootMm({ ...base, wordsChars: 0, termsChars: 0 }).last < a.last);
  // no bank lines: no bank box
  assert.ok(newCwFootMm({ ...base, bankLines: 0 }).last < a.last - 25);
  // bigger fonts need more room
  assert.ok(newCwFootMm({ ...base, itemFontPt: 14, totalsFontPt: 13 }).last > a.last);
});

test("Fix 57: the foot estimate replaces the generic one; 6 items fill one page, long invoices split", () => {
  const foot = { last: 112, cont: 39 };
  const one = paginatePrintItems(items(6), ctx({ footMm: foot, expandTable: true }));
  assert.equal(one.length, 1);
  assert.ok(one[0].fillMm > 20, `fill ${one[0].fillMm}`);
  const many = paginatePrintItems(items(30), ctx({ footMm: foot, expandTable: true, repeatHeader: true }));
  assert.ok(many.length >= 2);
  assert.equal(many.reduce((s, p) => s + p.items.length, 0), 30);
  // without footMm the old estimate is used (other layouts unchanged)
  const old = paginatePrintItems(items(6), ctx({ expandTable: true }));
  assert.notEqual(old[0].fillMm, one[0].fillMm);
});

test("Fix 57: inline item wrap is font-aware for New CW only", () => {
  assert.equal(itemLineWeight({ description: 'FILTER YARN 20"x4.5"', extraDesc: "FREE" }, true, 10), 1);
  assert.equal(itemLineWeight({ description: 'FILTER YARN 20"x4.5"', extraDesc: "FREE" }, true, 14), 2);
  assert.equal(itemLineWeight({ description: "A", extraDesc: "FREE" }, false, 14), 2, "other layouts: extra on its own line");
});

test("Fix 57: print sheet puts words + terms beside the totals and bank in its own box", () => {
  const src = readFileSync(new URL("../components/print-sheet.tsx", import.meta.url), "utf8");
  assert.match(src, /className="foot-lead-cell newcw-foot-left"/);
  assert.match(src, /en="Bank Account Details:"/);
  assert.doesNotMatch(src, /newcw-words-cap/);
  assert.match(src, /footMm: newCwFootMm\(/);
});

test("Fix 57b: words beside Subtotal rows, terms beside Total, so the line meets the Subtotal/Total line", async () => {
  const src = readFileSync(new URL("../components/print-sheet.tsx", import.meta.url), "utf8");
  assert.match(src, /rowSpan=\{n - 1\} colSpan=\{footLead\} className="foot-lead-cell newcw-foot-left newcw-foot-words"/);
  assert.match(src, /className="foot-lead-cell newcw-foot-left newcw-foot-terms"/);
  const { newCwFootMm } = await import("./print-paginate.ts");
  const base = { itemFontPt: 10, totalsFontPt: 11, totalsRows: 4, wordsChars: 62, termsChars: 10, bankLines: 0 };
  // 4 total rows: words box ≥ 3 rows, terms box ≥ 1 row
  assert.ok(newCwFootMm(base).last >= newCwFootMm({ ...base, termsChars: 0 }).last);
});

test("Fix 58: Place of Supply prints under the customer on every layout; PO No has its own tick", () => {
  const src = readFileSync(new URL("../components/print-sheet.tsx", import.meta.url), "utf8");
  assert.match(src, /className="invoice-bill-meta invoice-bill-place"/);
  assert.match(src, /opts\.showPlaceOfSupply === true && !voucher \? placeName : ""/);
  assert.doesNotMatch(src, /<dt>Place of Supply<\/dt>/, "no Place of Supply left in the right-hand boxes");
  assert.doesNotMatch(src, /showPlace=\{/);
  assert.match(src, /const showPo = opts\.showPoNo !== false/);
  assert.equal(parsePrintOpts("{}").showPoNo, true, "PO No stays on for existing users");
  assert.equal(parsePrintOpts(JSON.stringify({ showPoNo: false })).showPoNo, false);
  const design = readFileSync(new URL("../routes/_authed/invoice-design.tsx", import.meta.url), "utf8");
  assert.match(design, /setOpt\("showPoNo", v\)/);
});

test("Fix 59b: New CW totals are measured as printed (English / Arabic), on the real column widths, and never cut with …", () => {
  const src = readFileSync(new URL("../components/print-sheet.tsx", import.meta.url), "utf8");
  assert.match(src, /lab\("Taxable", "الخاضع للضريبة"\)/, "the Arabic half of each label counts toward the room needed");
  assert.match(src, /newcw \|\| headerOn \|\| hasCustomWidths/, "New CW always has explicit column widths, so the estimate equals the real columns");
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /layout-newcw \.invoice-a4-table tfoot \.inv-totals-label \{[^}]*text-overflow: clip/);
  assert.match(css, /layout-newcw \.invoice-a4-table tfoot \.inv-totals-row \{ align-items: center/);
  // The user's layout: no S.No, no GROSS, Qty / Rate / NET / VAT — totals start at Qty, and NET / VAT widths do not move that.
  const cols = ["desc", "qty", "unitPrice", "amount", "vat"];
  const labels = ["Subtotal / المجموع", "Taxable / الخاضع للضريبة", "VAT 5% / الضريبة 5%", "Total / الإجمالي"];
  const a = newCwTotalsStart({ cols, widths: { desc: 58, qty: 8, unitPrice: 12, amount: 12, vat: 10 }, labels, amountText: "4,410.00", totalsFontPt: 12 });
  const b = newCwTotalsStart({ cols, widths: { desc: 40, qty: 8, unitPrice: 12, amount: 22, vat: 18 }, labels, amountText: "4,410.00", totalsFontPt: 12 });
  assert.equal(a.start, 1);
  assert.equal(b.start, 1);
});

test("Fix 62: New CW signature title bars share one height so their borders sit on one line", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /layout-newcw \.newcw-sign-cap,\n\.invoice-a4\.layout-newcw \.newcw-sign-cap \* \{ line-height: 5mm; \}/);
  assert.match(css, /layout-newcw \.newcw-sign-cap \{ box-sizing: border-box; min-height: 7\.4mm; \}/);
  assert.match(css, /layout-newcw \.newcw-sign-cap \.invoice-ar \{ vertical-align: top; \}/, "the Arabic half must not make its bar taller");
  assert.match(css, /layout-newcw \.invoice-a4-foot \.sign-box \+ \.sign-box \.newcw-sign-cap \{ font-size: 7\.5pt; \}/, "the For <company>: title defaults to 7.5pt");
  assert.doesNotMatch(css, /sign-box \+ \.sign-box \.newcw-sign-cap \{ font-size: 7\.5pt !important/, "a Custom style must be able to override it");
});

test("Fix 112: the New CW stamp slot is as tall as the stamp, so the stamp ends under the 'For <company>:' bar", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const stampMm = Number(/\.sign-stamp \{[^}]*?height: (\d+)mm;/.exec(css)?.[1]);
  const slot = /layout-newcw \.sign-space \{ bottom: (\d+)mm; height: (\d+)mm; \}/.exec(css);
  const box = /layout-newcw \.invoice-a4-foot \.sign-box \{ min-height: (\d+)mm;/.exec(css);
  assert.ok(stampMm > 0 && slot && box);
  const bar = 7.4;
  assert.ok(Number(slot[2]) >= stampMm, "slot at least as tall as the stamp");
  assert.ok(Number(box[1]) >= bar + Number(slot[2]) + Number(slot[1]), "box holds the bar, the slot and the label space");
  const paginate = readFileSync(new URL("./print-paginate.ts", import.meta.url), "utf8");
  assert.match(paginate, /const sign = 39;/, "the page budget counts the taller box");
});
