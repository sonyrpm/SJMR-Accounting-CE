import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { classicShowsHsnColumn, printOptsWithForcedHsn } from "./print-hsn-desc.ts";
import { parsePrintOpts, invoiceTableCols } from "./invoice-theme.ts";

const ON = { tax_regime: "AE", einvoice_enabled: true };

test("Fix 664: UAE e-invoicing still shows the HS code column by default", () => {
  const opts = printOptsWithForcedHsn("invoice", ON, parsePrintOpts("{}"));
  assert.equal(opts.extraColOn, true);
  assert.ok(invoiceTableCols("zoho", opts).includes("extra"));
  assert.equal(classicShowsHsnColumn("invoice", parsePrintOpts("{}"), undefined, ON), true);
});

test("Fix 664: a company that switched the column off in Invoice Design keeps it hidden", () => {
  const off = parsePrintOpts(JSON.stringify({ extraColOn: false }));
  assert.equal(off.extraColOn, false);
  const opts = printOptsWithForcedHsn("invoice", ON, off);
  assert.equal(opts.extraColOn, false);
  assert.ok(!invoiceTableCols("zoho", opts).includes("extra"));
  assert.equal(classicShowsHsnColumn("invoice", off, undefined, ON), false);
});

test("Fix 664: the Invoice Design switch saves an explicit off while e-invoicing forces the column", () => {
  const card = readFileSync(new URL("../components/column-order-card.tsx", import.meta.url), "utf8");
  assert.match(card, /extraColOn: v \? true : hsnForced \? false : undefined/);
  const page = readFileSync(new URL("../routes/_authed/invoice-design.tsx", import.meta.url), "utf8");
  assert.match(page, /hsnForced=\{printForcesHsnColumn\("invoice"/);
});
