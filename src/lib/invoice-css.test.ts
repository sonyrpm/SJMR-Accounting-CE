import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CUSTOM_CSS_MAX, scopeInvoiceCss } from "./invoice-css.ts";
import {
  LAYOUT_PROFILE_KEYS,
  cleanProfile,
  layoutFileText,
  readLayoutFile,
  switchLayoutProfile,
} from "./invoice-layout-profiles.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const scope = ".invoice-a4.layout-newcw";

test("an empty style is fine and draws nothing", () => {
  assert.deepEqual(scopeInvoiceCss("", "newcw"), { ok: true, css: "", rules: 0 });
  assert.deepEqual(scopeInvoiceCss("  \n ", "newcw"), { ok: true, css: "", rules: 0 });
  assert.deepEqual(scopeInvoiceCss(undefined, "newcw"), { ok: true, css: "", rules: 0 });
});

test("every selector is scoped to this layout's invoice sheet", () => {
  const r = scopeInvoiceCss(".invoice-company, .invoice-bill-name > b { color: red !important; }\n& { margin: 0 }\n:scope .x { top: 1px }", "newcw");
  assert.ok(r.ok);
  assert.match(r.css, new RegExp(`^\\${scope}\\.invoice-company,|^\\.invoice-a4\\.layout-newcw \\.invoice-company,`));
  assert.ok(r.css.includes(`${scope} .invoice-bill-name > b{color: red !important;}`));
  assert.ok(r.css.includes(`${scope}{margin: 0}`), "& is the sheet itself");
  assert.equal(r.rules, 3);
  // a comment is dropped, and the layout id is part of the scope
  const t = scopeInvoiceCss("/* note */ td { padding: 1mm }", "tally2");
  assert.ok(t.ok && t.css.startsWith(".invoice-a4.layout-tally2 td{"));
});

test("@media print / screen blocks are scoped; every other at-rule is refused", () => {
  const r = scopeInvoiceCss("@media print { .a { color: #000 } .b { top: 0 } }", "newcw");
  assert.ok(r.ok);
  assert.ok(r.css.startsWith("@media print{"));
  assert.ok(r.css.includes(`${scope} .a{color: #000}`) && r.css.includes(`${scope} .b{top: 0}`));
  for (const bad of ["@page { margin: 0 }", "@import 'x.css';", "@font-face { font-family: x }", "@keyframes k { from { top:0 } }", "@media (min-width: 5px) { .a { top:0 } }", "@media print { @media screen { .a { top:0 } } }", "@supports (display:grid) { .a { top:0 } }"]) {
    const x = scopeInvoiceCss(bad, "newcw");
    assert.equal(x.ok, false, bad);
  }
});

test("anything that could reach outside the invoice or run code is refused", () => {
  const bad = [
    "body { background: red }",
    "html .x { top: 0 }",
    ".a body { top: 0 }",
    ":root { --x: 1 }",
    "* { top: 0 }",
    ".a { background: url(https://example.com/x.png) }",
    ".a { background: url(//example.com/x.png) }",
    ".a { background: url(data:text/html;base64,AAAA) }",
    ".a { background: url(data:image/svg+xml;base64,AAAA) }",
    ".a { background: url(x.png) }",
    ".a { width: expression(alert(1)) }",
    ".a { background: javascript:alert(1) }",
    ".a { -moz-binding: url(x) }",
    ".a { behavior: url(x.htc) }",
    ".a { position: fixed; top: 0 }",
    ".a { position:FIXED }",
    ".\\75rl { top: 0 }",
    ".a { top: 0 } </style><script>alert(1)</script>",
    ".a { background: image-set('x.png' 1x) }",
    ".a { top: 0",
    ".a { top: 0 } }",
    ".a { .b { top: 0 } }",
  ];
  for (const css of bad) assert.equal(scopeInvoiceCss(css, "newcw").ok, false, css);
  assert.equal(scopeInvoiceCss(".a{top:0}", "not-a-layout").ok, false);
  assert.equal(scopeInvoiceCss("x".repeat(CUSTOM_CSS_MAX + 1), "newcw").ok, false);
  const ok = scopeInvoiceCss(".logo { background: url(data:image/png;base64,iVBORw0KGgo=) no-repeat }", "newcw");
  assert.ok(ok.ok, "a small inline png is allowed");
});

test("the custom style is part of a layout's profile and its layout file; a bad file is refused", () => {
  assert.ok((LAYOUT_PROFILE_KEYS as readonly string[]).includes("invoice_custom_css"));
  const css = ".invoice-company { color: #123456 !important }";
  assert.equal(cleanProfile({ invoice_custom_css: css }).invoice_custom_css, css);
  assert.equal(cleanProfile({ invoice_custom_css: "x".repeat(CUSTOM_CSS_MAX + 500) }).invoice_custom_css?.toString().length, CUSTOM_CSS_MAX);
  const file = layoutFileText("newcw", { invoice_text_size: "large", invoice_custom_css: css });
  const back = readLayoutFile(file);
  assert.equal(back.layout, "newcw");
  assert.equal(back.profile.invoice_custom_css, css);
  const evil = JSON.stringify({ kind: "sjmr-invoice-layout", version: 1, layout: "newcw", settings: { invoice_custom_css: "body{display:none}" } });
  assert.throws(() => readLayoutFile(evil), /custom style was refused/);
  const evil2 = JSON.stringify({ kind: "sjmr-invoice-layout", version: 1, layout: "newcw", settings: { invoice_custom_css: ".a{background:url(http://x/y.png)}" } });
  assert.throws(() => readLayoutFile(evil2), /custom style was refused/);
  // an older file with no style loads as before
  assert.equal(readLayoutFile(layoutFileText("newcw", { invoice_text_size: "large" })).profile.invoice_custom_css, undefined);
});

test("a layout opened for the first time never inherits another layout's custom style", () => {
  const r = switchLayoutProfile({}, "newcw", { invoice_text_size: "large", invoice_custom_css: ".x{top:0}" }, "tally");
  assert.equal(r.fresh, true);
  assert.equal(r.load.invoice_custom_css, "");
  assert.equal(r.profiles.newcw?.invoice_custom_css, ".x{top:0}");
  const back = switchLayoutProfile(r.profiles, "tally", { invoice_text_size: "small", invoice_custom_css: "" }, "newcw");
  assert.equal(back.load.invoice_custom_css, ".x{top:0}");
});

test("the program draws the style, saves it checked, and old books get the column", () => {
  const sheet = read("../components/print-sheet.tsx");
  assert.match(sheet, /scopeInvoiceCss\(settings\.invoice_custom_css, layout\)/);
  assert.match(sheet, /<style data-invoice-custom-style="">\{customStyle\.css\}<\/style>/);
  const masters = read("./server/masters.ts");
  assert.match(masters, /typeof data\.invoice_custom_css === "string"/);
  assert.match(masters, /Custom style not saved:/);
  assert.match(masters, /invoice_custom_css = \$\$\{params\.length\}/);
  assert.match(read("./books-repair.ts"), /add column if not exists invoice_custom_css text not null default ''/);
  assert.match(read("../../migrations/0062_invoice_custom_css.sql"), /add column if not exists invoice_custom_css text not null default ''/);
  assert.match(read("./server/helpers.ts"), /invoice_custom_css: asStr\(row\.invoice_custom_css\)/);
  const page = read("../routes/_authed/invoice-design.tsx");
  assert.equal((page.match(/invoice_custom_css: appliedCss/g) || []).length >= 3, true);
  assert.match(page, /const designSettings = useMemo\([\s\S]*?invoice_custom_css: appliedCss/);
  assert.match(page, /data: dropUnchangedShared\(designSettings, previous,/);
  assert.match(page, /Load style file \(\.css\)/);
});

test("the example template file loads", () => {
  const text = read("../../public/templates/New CW - striped rows (example).json");
  const r = readLayoutFile(text);
  assert.equal(r.layout, "newcw");
  const checked = scopeInvoiceCss(r.profile.invoice_custom_css, "newcw");
  assert.ok(checked.ok && checked.rules >= 3);
});
