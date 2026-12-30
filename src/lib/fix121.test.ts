import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

/** The text of one @media block that starts at `head` (braces matched). */
function mediaBlock(css: string, head: string): string {
  const start = css.indexOf(head);
  assert.ok(start >= 0, `${head} is in the style sheet`);
  let depth = 0;
  for (let i = css.indexOf("{", start); i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  throw new Error("unterminated block");
}

test("phone width: lists become one card per row whatever the horizontal-scroll setting says", () => {
  const css = read("src/styles.css");
  const phone = mediaBlock(css, "@media (max-width: 640px) {\n  html:is(.sjmr-hscroll, :not(.sjmr-hscroll)) .sjmr-list > table > thead");
  assert.match(phone, /\.sjmr-list > table > tbody > tr > td::before \{\s*content: attr\(data-label\)/, "each cell shows its column name");
  assert.match(phone, /\.sjmr-list > table \{\s*min-width: 0 !important;/, "the 56rem minimum of the scrolling table is cancelled");
  assert.doesNotMatch(phone, /html:not\(\.sjmr-hscroll\) \.sjmr-list/, "no rule here may skip the setting");
  // the desktop and tablet rules stay as they were
  assert.ok(css.includes("@media (max-width: 860px) {\n  html:not(.sjmr-hscroll) .sjmr-list > table > thead"));
  assert.ok(css.includes("html.sjmr-hscroll .sjmr-list table {\n  width: max(100%, 56rem);"));
  // the phone block comes after the scrolling rules, so it wins a tie
  assert.ok(css.indexOf("@media (max-width: 640px) {\n  html:is(") > css.indexOf("html.sjmr-hscroll .sjmr-list table {\n  width: max(100%, 56rem);"));
});

test("phone width: an invoice line is a card (item and extra full width, quantity, unit and rate in one row)", () => {
  const css = read("src/styles.css");
  const phone = mediaBlock(css, "@media (max-width: 640px) {\n  html:is(");
  assert.match(phone, /table\.doc-lines,\s*table\.doc-lines > tbody \{\s*display: block;\s*width: 100% !important;\s*min-width: 0 !important;/, "beats the scrolling-table rule");
  assert.match(phone, /table\.doc-lines > tbody > tr \{\s*display: grid;\s*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/);
  for (const cell of ["item", "extra", "job", "income"]) assert.ok(phone.includes(`td[data-cell="${cell}"]`), cell);
  assert.match(phone, /input\[data-line-field="price"\][\s\S]*?font-size: 16px;/, "16 px stops the phone zooming into the field");
  // desktop is untouched: the word 'Line' only shows on the phone
  assert.match(css, /\.doc-line-word \{ display:none \}/);
  assert.match(phone, /table\.doc-lines \.doc-line-word \{\s*display: inline;/);
  const form = read("src/components/invoice-form.tsx");
  for (const cell of ["n", "item", "extra", "qty", "unit", "rate", "incl", "amt", "vat", "job", "income", "del"]) {
    assert.ok(form.includes(`data-cell="${cell}"`), `invoice line cell ${cell} is marked`);
  }
  assert.match(form, /className="mb-2 flex flex-wrap items-center justify-between gap-2"/, "the Add line row wraps");
});

test("phone width: the drop-down fits the screen and the top bar does not wrap", () => {
  const select = read("src/components/search-select.tsx");
  assert.match(select, /Math\.min\(Math\.max\(r\.width, 460\), Math\.max\(220, window\.innerWidth - 16\)\)/);
  const shell = read("src/components/app-shell.tsx");
  assert.match(shell, /role="menuitem"[\s\S]*?w-full rounded-md px-3 py-2 text-left text-sm hover:bg-sunken[\s\S]*?Sign out/, "Sign out is a menu item of the user chip (Fix 247), so the top bar has no extra text to wrap");
  assert.match(shell, /hidden text-sm text-muted underline-offset-4 hover:underline md:inline/, "Exit is a computer thing");
  assert.match(read("src/styles.css"), /\.search-select-option \{\s*white-space: normal;/);
});
