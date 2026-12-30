/**
 * Fix 487: VAT-inclusive rates keep the agreed price (UAE and other VAT countries). With the incl. VAT tick the Rate is the price
 * per unit INCLUDING VAT and is kept as typed; per tax rate the group's VAT is gross - round(gross / (1 + r)) and is shared over
 * the lines so every line's net + VAT is its agreed gross. 1 x 250.00 at 5% is 238.10 + 11.90 = 250.00 (was 11.91 / 250.01).
 * The end-to-end run (save, reopen, journal, VAT 201, PINT AE, credit notes, proforma conversion) is desktop/fix487.test.mjs.
 */
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { money } from "./money.ts";
import { inclRateOf, inclusiveLineNets, inclusiveReturn, netUnitPrice, shareUnits, splitInclusive } from "./incl-vat-split.ts";
import { commitIncl, inclGrossLine, inclKeepsGross, inclLineAmount, openedInclLine, toggleIncl } from "./incl-vat.ts";
import { creditReturnAmounts, type CreditReturnSource } from "./credit-note-entry.ts";
import { lineBasedNoteVat } from "./note-vat.ts";
import { linesFromInvoiceCopy } from "./invoice-copy.ts";
import { setActiveRegime, setLineVatChoice } from "./tax/meta.ts";
import { applyLineTaxes } from "./server/line-taxes.ts";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");
const dbs = new Set<PGlite>();
afterEach(async () => {
  setActiveRegime("AE");
  setLineVatChoice(null);
  const list = [...dbs];
  dbs.clear();
  await Promise.allSettled(list.map((db) => db.close()));
});

const incl = (gross: number, quantity = 1, rate = 0.05) => ({ quantity, unitPrice: gross, unitPriceIncl: gross, rate });
const excl = (price: number, quantity = 1, rate = 0.05) => ({ quantity, unitPrice: price, rate });
const sums = (r: NonNullable<ReturnType<typeof splitInclusive>>) => [money(r.subtotal - r.discount), r.vatAmount, r.totalAmount];

test("acceptance rows at 5% (Off mode, the UAE default): 1, 5 and 7 lines of 250.00 incl. VAT", () => {
  for (const [n, want] of [[1, [238.1, 11.9, 250]], [5, [1190.48, 59.52, 1250]], [7, [1666.67, 83.33, 1750]]] as const) {
    const r = splitInclusive(Array.from({ length: n }, () => incl(250)), { lineVat: false })!;
    assert.deepEqual(sums(r), want, `${n} line(s)`);
    for (const l of r.lines) assert.equal(money(l.amount + l.vatAmount), 250, "each line's net + VAT is the agreed gross");
    assert.equal(money(r.lines.reduce((s, l) => s + l.vatAmount, 0)), want[1], "line VAT adds up to the group VAT");
    assert.equal(money(r.lines.reduce((s, l) => s + l.amount, 0)), want[0]);
  }
  const five = splitInclusive(Array.from({ length: 5 }, () => incl(250)), { lineVat: false })!;
  assert.deepEqual(five.lines.map((l) => l.amount), [238.1, 238.1, 238.1, 238.09, 238.09], "largest remainder, ties to the earlier line");
});

test("group rule: VAT = gross - round(gross / 1.05), not the sum of rounded line VATs", () => {
  for (const g of [250, 99.99, 1, 0.21, 12345.67, 1049.99]) {
    const r = splitInclusive([incl(g)], { lineVat: false })!;
    assert.equal(r.vatAmount, money(g - money(g / 1.05)), String(g));
    assert.equal(r.totalAmount, g);
  }
});

test("qty > 1: the unit stays incl. VAT; the stored net price times qty is exactly the net (Fix 470b rule)", () => {
  const r = splitInclusive([incl(250, 3)], { lineVat: false })!;
  assert.deepEqual(sums(r), [714.29, 35.71, 750]);
  assert.equal(money(3 * r.lines[0].unitPrice), 714.29);
  assert.equal(netUnitPrice(714.29, 3), 238.097);
  assert.equal(netUnitPrice(238.1, 1), 238.1);
  assert.equal(netUnitPrice(100, 0), 100);
  for (const [net, q] of [[1000, 7], [0.01, 3], [33.33, 0.5], [1666.67, 7]] as const) assert.equal(money(q * netUnitPrice(net, q)), money(net), `${net}/${q}`);
});

test("a discount typed incl. VAT comes off the agreed gross; the books carry its net part", () => {
  const r = splitInclusive([incl(250), incl(250)], { discount: 10, discountIncl: 10, lineVat: false })!;
  assert.equal(r.totalAmount, 490);
  assert.equal(r.vatAmount, 23.33);
  assert.equal(r.discount, 9.52);
  assert.equal(r.discountIncl, 10);
  assert.equal(money(r.subtotal - r.discount + r.vatAmount), 490);
  // with an exclusive line in the document the discount is excl. VAT as before (shared by net)
  const m = splitInclusive([incl(250), excl(100)], { discount: 10, discountIncl: 10, lineVat: false })!;
  assert.equal(m.discountIncl, null);
  assert.equal(m.discount, 10);
  assert.equal(m.vatAmount, 16.4);
  assert.equal(m.totalAmount, 344.5);
});

test("mixed rates stay separate; an exclusive line in the same rate group keeps round(taxable x r)", () => {
  const rates = splitInclusive([incl(250, 1, 0.05), incl(100, 1, 0)], { lineVat: false })!;
  assert.deepEqual(sums(rates), [338.1, 11.9, 350]);
  assert.deepEqual(rates.lines.map((l) => l.vatAmount), [11.9, 0]);
  const both = splitInclusive([incl(250), excl(100)], { lineVat: false })!;
  assert.deepEqual(sums(both), [338.1, 16.9, 355]);
  assert.deepEqual(both.lines.map((l) => [l.amount, l.vatAmount]), [[238.1, 11.9], [100, 5]]);
  assert.equal(splitInclusive([excl(100), excl(50)], { lineVat: false }), null, "no inclusive line: the old calculation runs untouched");
});

test("zero-rated / exempt documents: an inclusive line's net is its gross", () => {
  for (const kind of ["ZERO", "EXEMPT", "REVERSE"]) {
    const r = splitInclusive([incl(250)], { kind, lineVat: false })!;
    assert.deepEqual(sums(r), [250, 0, 250], kind);
  }
});

test("inclusive rate groups reconcile for PINT AE even with line VAT rounding enabled", () => {
  for (const [count, net, vat, total] of [[5, 1190.48, 59.52, 1250], [7, 1666.67, 83.33, 1750]]) {
    const r = splitInclusive(Array.from({ length: count }, () => incl(250)), { lineVat: true })!;
    assert.deepEqual(sums(r), [net, vat, total]);
    for (const l of r.lines) assert.equal(money(l.amount + l.vatAmount), 250);
  }
  const mixed = splitInclusive([incl(250, 1, 0), ...Array.from({ length: 5 }, () => ({ quantity: 1, unitPrice: 238.1, rate: 0.05 }))], { lineVat: true })!;
  assert.equal(mixed.vatAmount, 59.55, "a separate group of exclusive lines keeps the line VAT setting");
});

test("credit notes: a full return copies net and VAT exactly; a partial return is pro rata on net and gross", () => {
  assert.deepEqual(inclusiveReturn(714.29, 35.71, 3, 3), { net: 714.29, vat: 35.71 });
  assert.deepEqual(inclusiveReturn(714.29, 35.71, 1, 3), { net: 238.1, vat: 11.9 });
  assert.deepEqual(inclusiveReturn(714.29, 35.71, 1, 3, { quantity: 2, net: 476.20, vat: 23.80 }), { net: 238.09, vat: 11.91 });
  assert.deepEqual(inclusiveReturn(238.09, 11.91, 1, 1), { net: 238.09, vat: 11.91 });
  const source: CreditReturnSource = {
    id: "i1", invoiceNo: "1", date: "2026-11-26", total: 750, credited: 0, availableCredit: 750, roundOffAmount: 0, creditedRoundOff: 0,
    placeOfSupplyId: "", jobId: "", vatKind: "STANDARD", vatRatePct: 5,
    lines: [{ id: "l1", itemId: "it1", description: "Pump", extraDesc: "", unit: "NOS", quantity: 3, returnedQuantity: 0, availableQuantity: 3, unitPrice: 238.097, amount: 714.29, vatAmount: 35.71, inclusive: true }],
  };
  const full = creditReturnAmounts(source, { l1: 3 });
  assert.deepEqual([full.net, full.tax, full.total], [714.29, 35.71, 750]);
  const part = creditReturnAmounts(source, { l1: 1 });
  assert.deepEqual([part.net, part.tax, part.total], [238.1, 11.9, 250]);
  // the server's check gives the same VAT
  const linked = { vatKind: "STANDARD", vatRatePct: 5, lines: [{ invoiceItemId: "l1", itemId: "it1", quantity: 3, amount: 714.29, vatAmount: 35.71, inclusive: true, net: 714.29 }] };
  assert.equal(lineBasedNoteVat(250, linked, [{ itemId: "it1", quantity: 1, invoiceItemId: "l1" }])!.vat, 11.9);
  assert.equal(lineBasedNoteVat(750, linked, [{ itemId: "it1", quantity: 3, invoiceItemId: "l1" }])!.vat, 35.71);
  // a document discount is shared exactly, so the nets add up to the saved taxable
  assert.deepEqual(inclusiveLineNets([238.1, 238.1], 9.52), [233.34, 233.34]);
  assert.equal(money(inclusiveLineNets([238.1, 238.09, 100], 10).reduce((s, v) => s + v, 0)), 566.19);
});

test("the tick keeps the typed number in VAT countries; India GST keeps the Fix 217/411 conversion", () => {
  setActiveRegime("AE");
  assert.equal(inclKeepsGross(), true);
  const line = { unitPrice: 250, inclTick: false, inclDirty: false };
  assert.deepEqual(toggleIncl(line, true, 0.05, true), { priceIncludesVat: false, inclTick: true, inclDirty: false }, "ticking does not convert the number");
  assert.deepEqual(commitIncl({ unitPrice: 250, inclTick: true, inclDirty: true }, 0.05, true), { inclDirty: false });
  assert.equal(inclLineAmount({ quantity: 1, unitPrice: 250, inclTick: true }, 0.05, true).amount, 238.1);
  assert.equal(inclGrossLine({ inclTick: true }), true);
  assert.equal(inclGrossLine({ priceIncludesVat: true }), true);
  assert.equal(inclGrossLine(toggleIncl({ unitPrice: 250, priceIncludesVat: true, inclTick: true }, false, 0.05, true)), false);
  assert.deepEqual(openedInclLine({ unitPrice: 238.1, unitPriceIncl: 250 }).unitPrice, 250, "reopened: the Rate box shows the rate incl. VAT");
  assert.equal(openedInclLine({ unitPrice: 238.1, unitPriceIncl: 250 }).inclTick, true);
  assert.equal(openedInclLine({ unitPrice: 100, unitPriceIncl: null }).inclTick, undefined);
  assert.equal(inclKeepsGross("IN"), false, "India GST: unchanged");
  assert.equal(inclRateOf(""), null);
  assert.equal(inclRateOf("250"), 250);
  assert.equal(inclRateOf(-1), null);
  assert.deepEqual(shareUnits([1, 1, 1], 2), [1, 1, 0]);
});

test("copying an inclusive invoice line copies the rate incl. VAT with the tick on; ordinary lines are unchanged", () => {
  const [a, b] = linesFromInvoiceCopy(
    [{ itemId: "it1", quantity: 1, unitPrice: 238.1, unitPriceIncl: 250, taxRateId: "tax-vat5" }, { itemId: "it2", quantity: 2, unitPrice: 100, taxRateId: "tax-vat5" }],
    "tax-vat5", 0.05, [{ id: "tax-vat5", rate: 0.05 }],
  );
  assert.deepEqual([a.unitPrice, a.inclTick, a.amount, a.vatAmount], [250, true, 238.1, 11.9]);
  assert.deepEqual([b.unitPrice, b.inclTick, b.amount, b.vatAmount], [100, undefined, 200, 10]);
});

test("applyLineTaxes (server): inclusive lines are split, stored net price and VAT agree, ordinary documents are untouched", async () => {
  setActiveRegime("AE");
  setLineVatChoice(false);
  const db = new PGlite();
  dbs.add(db);
  const sql = { async query<T>(text: string, params: unknown[] = []) { return (await db.query<T>(text, params)).rows; } } as unknown as Sql;
  await db.exec("create table settings (id text primary key, place_of_supply boolean not null default false, vat_line_rounding boolean); insert into settings (id, vat_line_rounding) values ('company', false)");
  for (const t of ["invoices", "proformas", "quotations", "purchases"]) {
    await db.exec(`create table ${t} (id text primary key, vat_kind text default 'STANDARD', vat_amount double precision, discount double precision default 0, vat_rate_pct double precision)`);
  }
  for (const [t, fk] of [["invoice_items", "invoice_id"], ["proforma_items", "proforma_id"], ["quotation_items", "quotation_id"], ["purchase_items", "purchase_id"], ["purchase_order_items", "po_id"]]) {
    await db.exec(`create table ${t} (id text primary key, ${fk} text, amount double precision, vat_amount double precision, tax_rate_value double precision, sort_order integer default 0)`);
  }
  const header = { percent: 5, taxRateId: "tax-vat5", taxName: "VAT@5%", kind: "STANDARD" };
  const items = Array.from({ length: 7 }, () => ({ amount: 238.1, vatAmount: 0, taxRateId: "tax-vat5", quantity: 1, unitPrice: 250, unitPriceIncl: 250 as number | null }));
  const r = await applyLineTaxes(sql, items, header, 0, "sale");
  assert.equal(r.inclusive, true);
  assert.deepEqual([r.subtotal, r.vatAmount, r.totalAmount], [1666.67, 83.33, 1750]);
  for (const it of items) assert.equal(money(it.amount + it.vatAmount), 250);
  const cols = await sql.query<{ column_name: string }>("select column_name from information_schema.columns where column_name in ('unit_price_incl','discount_incl') order by table_name");
  assert.equal(cols.length, 6, "the new columns are added on old books");
  const plain = [{ amount: 100, vatAmount: 0, taxRateId: "tax-vat5", quantity: 1, unitPrice: 100 }];
  const p = await applyLineTaxes(sql, plain, header, 0, "sale");
  assert.equal(p.inclusive, false);
  assert.deepEqual([p.subtotal, p.vatAmount, p.totalAmount], [100, 5, 105]);
  // purchases keep the old behaviour (the inclusive split is a sales-side rule)
  const buy = [{ amount: 238.1, vatAmount: 0, taxRateId: "tax-vat5", quantity: 1, unitPrice: 238.1, unitPriceIncl: 250 }];
  assert.equal((await applyLineTaxes(sql, buy, header, 0, "purchase")).inclusive, false);
});

test("migration, books-repair, Fix 411 panel and the dev map", () => {
  const mig = read("migrations/0125_incl_vat_gross_rate.sql");
  for (const t of ["invoice_items", "proforma_items", "quotation_items"]) assert.match(mig, new RegExp(`alter table ${t} add column if not exists unit_price_incl double precision`));
  for (const t of ["invoices", "proformas", "quotations"]) assert.match(mig, new RegExp(`alter table ${t} add column if not exists discount_incl double precision`));
  const repair = read("src/lib/books-repair.ts");
  assert.match(repair, /Fix 487 \(migration 0125\)/);
  assert.match(repair, /invoice_items add column if not exists unit_price_incl/);
  const form = read("src/components/invoice-form.tsx");
  assert.match(form, /Amount excl\. \{taxWord\(\)\}/);
  assert.match(form, /unitPriceIncl/);
  assert.match(form, /discountIncl/);
});
