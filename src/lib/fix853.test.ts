// Fix 853: Android app: links open inside the loaded page, a readable dark design that leaves paper alone.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { opensInside } from "@/lib/app-links";

const src = (p: string) => readFileSync(p, "utf8");
const css = src("src/styles.css");

test("in the app a link to another screen opens inside the loaded page; the same screen and the sign-in page load fresh", () => {
  const id = (p: string) => p === "/login" ? "/login" : p === "/" ? "/_authed/" : /^\/invoices\/./.test(p) ? "/_authed/invoices/$id" : p.startsWith("/none") ? undefined : `/_authed${p}`;
  const router = { navigate: () => undefined, getMatchedRoutes: (p: string) => [[], {}, id(p) ? { id: id(p)! } : undefined] as const };
  const O = "http://100.64.0.1:18765", ok = (from: string, to: string) => opensInside(router, from, new URL(to, O + from), O);
  assert.equal(ok("/", "/reports?tab=sales"), true); assert.equal(ok("/invoices", "/invoices/12"), true); assert.equal(ok("/settings", "/"), true);
  for (const [a, b] of [["/invoices/new", "/invoices/new"], ["/invoices/1", "/invoices/2"], ["/reports", "/reports?tab=vat"], ["/", "/login"], ["/login", "/"], ["/", "/none"], ["/", "https://sjmrsoft.com/"]]) assert.equal(ok(a!, b!), false, `${a} -> ${b}`);
  assert.match(src("src/components/app-shell.tsx"), /useEffect\(\(\) => keepLinksInside\(router\), \[router\]\)/);
  assert.match(src("src/components/new-doc-button.tsx"), /if \(!handled && !openInside\(to\)\) window\.location\.assign\(to\)/);
});

const block = css.slice(css.indexOf("html[data-sjmr-dark] {"), css.indexOf("}", css.indexOf("html[data-sjmr-dark] {")));
const colour = (name: string) => { const m = new RegExp(`--color-${name}:(#[0-9a-f]{6})`).exec(block); assert.ok(m, name); return m![1]; };
const light = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: string, b: string) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("every dark text colour is readable on every dark background it is used on", () => {
  for (const bg of ["bg", "surface", "sunken"]) for (const fg of ["fg", "muted", "primary", "danger", "success", "warn"]) assert.ok(contrast(colour(fg), colour(bg)) >= 4.5, `${fg} on ${bg}: ${contrast(colour(fg), colour(bg)).toFixed(1)}`);
  for (const k of ["danger", "success", "warn"]) assert.ok(contrast(colour(k), colour(`${k}-bg`)) >= 4.5, k);
  assert.ok(contrast(colour("primary-fg"), colour("primary")) >= 4.5);
});

test("the dark rules are for the screen only, and a document on the screen stays white paper", () => {
  const at = css.indexOf("/* Fix 853: the dark design of the phone app");
  assert.ok(at > 0); assert.match(css.slice(at), /^[^\n]*\n@media screen \{/);
  assert.match(css.slice(at), /:is\(\.invoice-a4, \.print-stage, \.invoice-preview-wrap \.invoice-a4, \[data-light-screen\]\) \{\s*color-scheme:light;/);
  assert.match(css.slice(at), /:is\(\.invoice-a4, \[data-light-screen\]\) :is\(\.money-mark[^{]*\{ filter:none \}/);
});

test("what the program fills in by itself does not make a blank invoice or purchase bill unsaved", () => {
  const inv = src("src/components/invoice-form.tsx");
  assert.match(inv, /const next: InvoiceFormState = \{\s*\.\.\.p,\s*taxRateId: def\.id,[\s\S]{0,700}?if \(cleanRef\.current === formStamp\(p\)\) cleanRef\.current = formStamp\(next\);/);
  assert.match(inv, /const next = \{ \.\.\.prev, items \};\s*if \(cleanRef\.current === formStamp\(prev\)\) cleanRef\.current = formStamp\(next\);/);
  assert.match(src("src/components/purchase-form.tsx"), /untouched \? "new" : purchaseSnap, purchaseEpoch/);
});
