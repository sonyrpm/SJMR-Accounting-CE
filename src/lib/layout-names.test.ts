// CE Fix 10: the invoice layouts have SJMR's own names, never the name of another program or of a customer. The saved ids stay as they are.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { asLayout, INVOICE_LAYOUTS, layoutAllowed, layoutForBooks } from "./invoice-theme.ts";

const OTHERS = /tally|zoho|\bcw\d?\b|quickbooks|xero|busy|marg|تالي|زوهو|نيو/i;
const read = (file: string) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");

test("no layout is named after another program", () => {
  for (const l of INVOICE_LAYOUTS) for (const word of [l.label, l.labelAr, l.hint]) assert.doesNotMatch(word, OTHERS, l.id);
  const name = (id: string) => INVOICE_LAYOUTS.find((l) => l.id === id)?.label;
  assert.deepEqual(["tally", "tally2", "zoho", "newcw", "newcw2", "newcw3", "newcw4", "gst-tally", "gst-zoho"].map(name),
    ["Standard", "Standard Plus", "Corporate", "Trade", "Trade Compact", "Trade Detail", "Trade Split", "Standard GST", "Corporate GST"]);
});

test("within one company every name is there once, and the same sheet has the same name in every country", () => {
  for (const [india, general] of [[false, false], [true, false], [false, true]]) {
    const names = INVOICE_LAYOUTS.filter((l) => layoutAllowed(l.id, india, general)).map((l) => l.label);
    assert.equal(new Set(names).size, names.length, names.join(", "));
  }
  const pairs = { "gen-standard": "tally", "gen-standard-plus": "tally2", "gen-trade": "newcw", "gen-trade-compact": "newcw2", "gen-trade-detail": "newcw3", "gen-trade-split": "newcw4", "gen-corporate": "zoho" };
  for (const [a, b] of Object.entries(pairs)) assert.equal(INVOICE_LAYOUTS.find((l) => l.id === a)?.label, INVOICE_LAYOUTS.find((l) => l.id === b)?.label);
});

test("a layout saved before keeps working: the ids did not change", () => {
  for (const id of ["tally", "tally2", "zoho", "newcw", "newcw2", "newcw3", "newcw4"] as const) assert.equal(layoutForBooks(asLayout(id), false), id);
  for (const id of ["gst-tally", "gst-zoho"] as const) assert.equal(layoutForBooks(asLayout(id), true), id);
});

test("the design screen, the settings, the manual and the example file use the new names", () => {
  const shown = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  for (const file of ["src/routes/_authed/invoice-design.tsx", "src/routes/_authed/settings.tsx", "src/routes/_authed/shortcuts.tsx"]) assert.doesNotMatch(shown(read(file)), /Tally|ZOHO|Zoho|New CW/, file);
  for (const file of fs.readdirSync(new URL("../../docs/user-manual/", import.meta.url)).filter((f) => f.endsWith(".html"))) assert.doesNotMatch(read(`docs/user-manual/${file}`), /tally|zoho|new cw/i, file);
  assert.deepEqual(fs.readdirSync(new URL("../../public/templates/", import.meta.url)).filter((f) => f !== "New CW - striped rows (example).json"), ["Trade - striped rows (example).json"]);
});
