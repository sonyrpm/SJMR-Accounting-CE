import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  footerLine,
  MARGIN_LIMITS,
  narrowColumnsMm,
  PAGE_EXTRAS_OFF,
  pageExtrasAttrs,
  pageExtrasBottomMm,
  pageExtrasFigureScale,
  pageExtrasFontFactor,
  pageExtrasIdle,
  pageExtrasSideMm,
  pageExtrasTopMm,
  parsePageExtras,
} from "./page-extras.ts";
import { parsePrintOpts } from "./invoice-theme.ts";
import { TAB_OPTS } from "./design-tools.ts";

test("Fix 439: every part is off until switched on; off changes nothing on the page", () => {
  assert.deepEqual(parsePageExtras(undefined), PAGE_EXTRAS_OFF);
  assert.deepEqual(parsePageExtras("x"), PAGE_EXTRAS_OFF);
  const chosenButOff = parsePageExtras({ fontBody: "verdana", footerText: "Hi", topMm: 20, leftMm: 5, letterhead: true });
  assert.equal(pageExtrasIdle(chosenButOff), true, "values without their switch do nothing");
  assert.deepEqual(pageExtrasAttrs(chosenButOff), { className: "", style: {} });
  assert.equal(pageExtrasTopMm(chosenButOff) + pageExtrasBottomMm(chosenButOff) + pageExtrasSideMm(chosenButOff), 0);
  assert.equal(pageExtrasFontFactor(chosenButOff), 1);
  assert.equal(pageExtrasFigureScale(chosenButOff), 1);
  assert.equal(footerLine(chosenButOff, 1, 2), "");
  assert.equal(parsePrintOpts("{}").pageExtras, undefined, "old saved designs have no page extras");
});

test("Fix 439: values are cleaned and kept within limits", () => {
  const x = parsePageExtras({ fonts: true, fontHead: "nope", fontBody: "times", margins: true, topMm: 999, bottomMm: -3, leftMm: 30, rightMm: "7.3", footer: true, footerText: "A\u0007B".padEnd(300, "x") });
  assert.equal(x.fontHead, "", "unknown font = layout's own");
  assert.equal(x.fontBody, "times");
  assert.equal(x.topMm, MARGIN_LIMITS.top);
  assert.equal(x.bottomMm, 0);
  assert.equal(x.leftMm, MARGIN_LIMITS.side);
  assert.equal(x.rightMm, 7.5);
  assert.equal(x.footerText.startsWith("AB"), true, "control characters removed");
  assert.equal(x.footerText.length, 120);
  assert.equal(x.pageNo, true, "page number is on unless turned off");
});

test("Fix 439: switched on, the page gets its classes, the plan loses the space and the footer reads Page x of y", () => {
  const x = parsePageExtras({ fonts: true, fontNum: "courier", footer: true, footerText: "Thanks", margins: true, topMm: 20, bottomMm: 10, leftMm: 5, rightMm: 4, letterhead: true });
  const a = pageExtrasAttrs(x);
  for (const c of ["px-font-num", "px-margins", "px-letterhead", "px-footer-on"]) assert.match(a.className, new RegExp(c));
  assert.equal(a.style["--px-left"], "5mm");
  assert.equal(pageExtrasTopMm(x), 20);
  assert.equal(pageExtrasBottomMm(x), 10 + 5, "bottom margin + the footer line");
  assert.equal(pageExtrasSideMm(x), 9);
  assert.ok(pageExtrasFigureScale(x) > 1, "Courier figures are wider");
  assert.equal(footerLine(x, 2, 3), "Thanks   ·   Page 2 of 3");
  assert.equal(footerLine({ ...x, footerText: "" }, 1, 1), "Page 1 of 1");
  assert.equal(footerLine({ ...x, pageNo: false, footerText: "" }, 1, 1), "", "nothing to print = no line");
});

test("Fix 439: GST columns give the side margins from the Description, or shrink together when it is too narrow", () => {
  assert.deepEqual(narrowColumnsMm([10, 80, 20, 20], 1, 10), [10, 70, 20, 20]);
  const tight = narrowColumnsMm([10, 30, 20, 20], 1, 20);
  assert.equal(Math.round(tight.reduce((a, b) => a + b, 0)), 60);
  assert.deepEqual(narrowColumnsMm([10, 30], 1, 0), [10, 30]);
});

test("Fix 439: wired into both sheets, the design screen and Reset of the Page tab", () => {
  const sheet = readFileSync("src/components/print-sheet.tsx", "utf8");
  assert.match(sheet, /\$\{pxAttrs\.className\}\$\{generalLook\}`\}/);
  assert.match(sheet, /footerLine\(px, pageIndex \+ 1, pageCount\)/);
  assert.match(sheet, /topMm: asTopMm\(settings\.invoice_top_mm\) \+ pageExtrasTopMm\(/);
  const gst = readFileSync("src/components/print/gst/gst-sheet.tsx", "utf8");
  assert.match(gst, /pageExtrasAttrs\(model\.pageExtras\)\.className/);
  assert.match(gst, /footerLine\(model\.pageExtras, pageIndex \+ 1, pageCount\)/);
  const model = readFileSync("src/lib/gst-sheet-model.ts", "utf8");
  assert.match(model, /const frameMm = budget\.frame - \(marginsActive\(px\) \? px\.topMm \+ px\.bottomMm : 0\);/);
  const design = readFileSync("src/routes/_authed/invoice-design.tsx", "utf8");
  assert.match(design, /<PageExtrasCard value=\{parsePageExtras\(opts\.pageExtras\)\} onChange=\{\(next\) => setOpt\("pageExtras", next\)\} \/>/);
  assert.ok(TAB_OPTS.page.includes("pageExtras"));
  const css = readFileSync("src/styles.css", "utf8");
  assert.match(css, /\.invoice-a4\.invoice-page\.px-letterhead :is\(/);
  assert.match(css, /\.invoice-a4\.invoice-page \.px-footer \{/);
});
