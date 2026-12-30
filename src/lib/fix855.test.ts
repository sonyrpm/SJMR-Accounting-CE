// Fix 855: compact invoice / quotation / proforma / purchase order form of the PC: the party row, stock and last price, Save & Print.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { creditState, lastPriceFor, qtyText, shortOf } from "./sale-facts.ts";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const party = (balance: number, limit: number | null) => ({ balance, limit, overdue: 0, overdueCount: 0, oldestDays: 0 });

test("the credit limit: left now, over by what this document adds; no limit or 0 says nothing", () => {
  assert.equal(creditState(party(500, null), 100), null);
  assert.equal(creditState(party(500, 0), 100), null);
  assert.deepEqual(creditState(party(500, 2000), 1000), { limit: 2000, left: 1500, over: 0 });
  assert.deepEqual(creditState(party(500, 2000), 1500), { limit: 2000, left: 1500, over: 0 }, "exactly at the limit is not over");
  assert.deepEqual(creditState(party(500, 2000), 1776), { limit: 2000, left: 1500, over: 276 });
  assert.equal(creditState(party(-100, 2000), 0)!.left, 2100);
});

test("the short quantity counts every line of the item in its stock unit", () => {
  const lines = [{ itemId: "a", quantity: 5 }, { itemId: "a", quantity: 1, unitFactor: 10 }, { itemId: "b", quantity: 99 }];
  assert.equal(shortOf(lines, "a", 20), 0);
  assert.equal(shortOf(lines, "a", 12), 3);
  assert.equal(shortOf(lines, "a", -4), 15, "a negative stock counts as nothing there");
  assert.equal(shortOf([{ itemId: "a", quantity: 0.3 }], "a", 0.1), 0.2);
  assert.equal(qtyText(0.30000000000000004), "0.3");
});

test("the last price follows the unit of the line, and the price incl. tax only while the company keeps it", () => {
  const last = { price: 10, priceIncl: 10.5, unit: "NOS", factor: 1, date: "2026-12-01" };
  assert.deepEqual(lastPriceFor(last, 1, false), { price: 10, incl: false });
  assert.deepEqual(lastPriceFor(last, 1, true), { price: 10.5, incl: true });
  assert.deepEqual(lastPriceFor(last, 12, false), { price: 120, incl: false }, "sold by the piece, now by the carton of 12");
  assert.deepEqual(lastPriceFor({ ...last, price: 120, priceIncl: null, factor: 12 }, 1, true), { price: 10, incl: false });
});

test("compact only on the PC: Classic and the phone keep their own form", () => {
  const sales = read("src/components/invoice-form.tsx"), order = read("src/components/purchase-form.tsx");
  assert.match(sales, /const compact = !classic && !phoneSize;/);
  assert.match(order, /const compact = !classic && !phoneSize;/, "purchase order (Fix 855) and purchase bill (Fix 857)");
  for (const source of [sales, order]) {
    assert.match(source, /data-compact-head=""/);
    assert.match(source, /data-save-print=""/);
    assert.match(source, /data-add-line=\{compact \? "1" : undefined\}/, "the keyboard shortcut still finds Add line");
  }
  const head = sales.slice(sales.indexOf("data-compact-head"), sales.indexOf('data-more-grid=""'));
  for (const part of ["{fNo}", "{fDate}", "fDue", "customerPicker", "<PartyRow", "{moreButton}"]) assert.ok(head.includes(part), part);
  const more = sales.slice(sales.indexOf('data-more-grid=""'), sales.indexOf("{billingNote}", sales.indexOf("data-compact-head")));
  for (const part of ["{fPo}", "{fTax}", "{fPlaceInv}", "{fPlaceOther}", "{fSupply}", "{fSlot3}", "{refProformaField}", "refQuotationField", "{termsArea}", "{gstxBlock}"]) assert.ok(more.includes(part), `${part} stays reachable`);
});

test("Save & Print prints only a saved document, once; a plain save after it does not print", () => {
  const sales = read("src/components/invoice-form.tsx");
  assert.equal(sales.split("printSaved(res.id);").length - 1, 3, "invoice, quotation, proforma");
  assert.match(sales, /printAfterRef\.current = false;\s+openPrintPreview\(kind, id\);/);
  assert.match(sales, /cleanRef\.current\) return;\s+wantPrint\(print\);/, "every new save question starts without printing unless asked");
  assert.match(sales, /data-credit-warning=""/);
  const order = read("src/components/purchase-form.tsx");
  assert.match(order, /const startSave = \(print = false\) => \{ printAfter\.current = print; return save\(\); \};/);
  assert.match(order, /if \(printAfter\.current\) openPrintPreview\("purchase-order", r\.id\);/);
});

test("both switches are on by default, also in old books; the facts are a main-PC reading action", () => {
  for (const key of ["sale_customer_row", "sale_line_facts"]) {
    assert.match(read("migrations/0160_sale_facts.sql"), new RegExp(`add column if not exists ${key} boolean not null default true`));
    assert.match(read("src/lib/books-repair.ts"), new RegExp(`${key} boolean not null default true`));
    assert.match(read("src/lib/server/helpers.ts"), new RegExp(`${key}: row\\.${key} !== false`));
    assert.match(read("src/lib/server/masters.ts"), new RegExp(`"${key}"`));
    assert.match(read("src/routes/_authed/settings.tsx"), new RegExp(`set\\("${key}", on\\)`));
  }
  assert.match(read("desktop/server-fns-manifest.mjs"), /"sale-facts\.saleFacts"/);
});
