/**
 * Fix 481: UAE "item line VAT rounding" (settings.vat_line_rounding) is Off by default per UAE MoF Electronic
 * Invoicing Guidelines v2.1 (25 Nov 2026), §12.2 item 5. Invoice VAT is calculated once per tax rate on that rate's
 * taxable total and rounded half-up to the fils; line VAT (BTAE-08) is allocated so the lines add up to the header
 * (allocateLineVat). Explicit On via the Fix 409 switches still works, and saved/issued invoices keep their stored VAT.
 */
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { documentVat, lineVatOn } from "./tax-options.ts";
import { allocateLineVat } from "./vat-allocate.ts";
import { lineVatChoice, setActiveRegime, setLineVatChoice } from "./tax/meta.ts";
import { applyWindowProfile, readLineVatChoice } from "./tax/active.ts";
import { computeDocumentTax } from "./tax/engine.ts";
import { applyLineTaxes } from "./server/line-taxes.ts";
import { refreshDocumentTax } from "./tax/document-tax.ts";
import { ensureTaxEngineTables } from "../../desktop/feature-schema.mjs";
import { buildPintAe, type PintDoc, type PintLine } from "./tax/packs/ae/pint-ae.ts";
import { money } from "./money.ts";

const { vatLineState, writeOpenVatLine }: any = await import(/* @vite-ignore */ String("../../desktop/vat-line-switch.mjs"));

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

function newDb() {
  const db = new PGlite();
  dbs.add(db);
  const sql = { async query<T>(text: string, params: unknown[] = []) { return (await db.query<T>(text, params)).rows; } } as unknown as Sql;
  return { db, sql, q: (text: string, params: unknown[] = []) => sql.query<Record<string, unknown>>(text, params) };
}

const FZ_LINES = [
  { amount: 10.1, rate: 0.05 },
  { amount: 10.1, rate: 0.05 },
  { amount: 10.1, rate: 0.05 },
  { amount: 10.1, rate: 0.05 },
  { amount: 10.1, rate: 0.05 },
  { amount: 10.0, rate: 0.05 },
];

function buildFz0049Xml(lineVats: number[], total: number, rulesOn: string): ReturnType<typeof buildPintAe> {
  const seller = {
    name: "Al Noor Trading LLC",
    tradeName: "Al Noor",
    trn: "100234567890003",
    address: "Office 12, Al Nahda Street",
    city: "Sharjah",
    emirate: "SHJ",
    legalId: "1234567",
    legalIdType: "TL",
    legalIdIssuer: "Sharjah Economic Development Department",
  };
  const buyer = {
    name: "Noor Electronics",
    trn: "134567890123003",
    address: "Street 4",
    city: "Abu Dhabi",
    emirate: "AUH",
  };
  const baseAmounts = [10.1, 10.1, 10.1, 10.1, 10.1, 10.0];
  const lines: PintLine[] = baseAmounts.map((gross, i) => ({
    name: `Item ${i + 1}`,
    description: `Item ${i + 1}`,
    quantity: 1,
    unitCode: "C62",
    gross,
    discount: 0,
    vat: lineVats[i],
    ratePct: 5,
    category: "S",
    isService: false,
    hsCode: "85171200",
  }));
  const doc: PintDoc = {
    kind: "invoice",
    no: "FZ-INV/2026/0049",
    issueDate: "2026-11-25",
    issueTime: "10:00:00",
    dueDate: "2026-11-25",
    currency: "AED",
    paymentMeansCode: "10",
    seller,
    buyer,
    lines,
    roundOff: 0,
    storedTotal: total,
    rulesOn,
  };
  return buildPintAe(doc);
}

test("Fix 481: null or missing settings.vat_line_rounding means Off for the UAE pack; explicit On still works", async () => {
  setActiveRegime("AE");
  setLineVatChoice(null);
  assert.equal(lineVatChoice(), null);
  assert.equal(lineVatOn(), false);

  // Missing column reads null -> Off
  const { db, sql } = newDb();
  await db.exec("create table settings (id text primary key); insert into settings values ('company')");
  assert.equal(await readLineVatChoice(sql), null);

  // Explicit null in settings reads null -> Off
  await db.exec("alter table settings add column vat_line_rounding boolean");
  assert.equal(await readLineVatChoice(sql), null);
  applyWindowProfile({ tax_regime: "AE", vat_line_rounding: null });
  assert.equal(lineVatOn(), false);

  // Explicit true turns On
  await db.exec("update settings set vat_line_rounding = true");
  assert.equal(await readLineVatChoice(sql), true);
  applyWindowProfile({ tax_regime: "AE", vat_line_rounding: true });
  assert.equal(lineVatOn(), true);
});

test("Fix 481: FZ-INV/2026/0049 (5 x 10.10 + 1 x 10.00 @ 5%) gives VAT 3.03, total 63.53, line VATs summing to 3.03", async () => {
  setActiveRegime("AE");
  setLineVatChoice(null);

  // 1. Header calculation & line allocation
  assert.deepEqual(documentVat(FZ_LINES, 0, "STANDARD", "sale"), {
    subtotal: 60.5,
    vatAmount: 3.03,
    totalAmount: 63.53,
  });
  const alloc = allocateLineVat({ lines: FZ_LINES, discount: 0, kind: "STANDARD", role: "sale" });
  assert.equal(alloc.vatAmount, 3.03);
  assert.equal(alloc.totalAmount, 63.53);
  const lineVats = alloc.lines.map((l) => l.vatAmount);
  assert.deepEqual(lineVats, [0.51, 0.51, 0.51, 0.5, 0.5, 0.5]);
  assert.equal(money(lineVats.reduce((s, v) => s + v, 0)), 3.03);

  // 2. Tax engine
  const engine = computeDocumentTax({
    regime: "AE",
    docType: "invoice",
    role: "sale",
    date: "2026-11-25",
    kind: "STANDARD",
    discount: 0,
    lines: FZ_LINES.map((l) => ({ amount: l.amount, ratePct: 5 })),
  });
  assert.equal(engine.subtotal, 60.5);
  assert.equal(engine.taxTotal, 3.03);
  assert.equal(engine.total, 63.53);
  assert.equal(money(engine.lines.reduce((s, l) => s + l.taxes[0].amount, 0)), 3.03);

  // 3. applyLineTaxes on books with vat_line_rounding = null
  const { db, sql } = newDb();
  await db.exec("create table settings (id text primary key, place_of_supply boolean not null default false, vat_line_rounding boolean); insert into settings (id) values ('company')");
  for (const t of ["invoices", "proformas", "quotations", "purchases"]) {
    await db.exec(`create table ${t} (id text primary key, vat_kind text default 'STANDARD', vat_amount double precision, discount double precision default 0, vat_rate_pct double precision)`);
  }
  for (const [t, fk] of [["invoice_items", "invoice_id"], ["proforma_items", "proforma_id"], ["quotation_items", "quotation_id"], ["purchase_items", "purchase_id"], ["purchase_order_items", "po_id"]]) {
    await db.exec(`create table ${t} (id text primary key, ${fk} text, amount double precision, vat_amount double precision, tax_rate_value double precision, sort_order integer default 0)`);
  }
  const items = FZ_LINES.map((l) => ({ amount: l.amount, vatAmount: 0, taxRateId: "tax-vat5" }));
  const applied = await applyLineTaxes(sql, items, { percent: 5, taxRateId: "tax-vat5", taxName: "VAT@5%", kind: "STANDARD" }, 0, "sale");
  assert.deepEqual([applied.subtotal, applied.vatAmount, applied.totalAmount], [60.5, 3.03, 63.53]);
  assert.equal(money(items.reduce((s, it) => s + it.vatAmount, 0)), 3.03);

  // 4. PINT AE XML (1.0.4 and 1.0.5)
  for (const rulesOn of ["2026-11-25", "2026-12-03"]) {
    const res = buildFz0049Xml(lineVats, 63.53, rulesOn);
    assert.deepEqual(res.problems, []);
    assert.match(res.xml, /<cbc:TaxAmount currencyID="AED">3\.03<\/cbc:TaxAmount>/);
    assert.match(res.xml, /<cbc:TaxInclusiveAmount currencyID="AED">63\.53<\/cbc:TaxInclusiveAmount>/);
    assert.match(res.xml, /<cbc:PayableAmount currencyID="AED">63\.53<\/cbc:PayableAmount>/);
    const lineMatches = [...res.xml.matchAll(/<cac:ItemPriceExtension>[\s\S]*?<cbc:TaxAmount currencyID="AED">([^<]+)<\/cbc:TaxAmount>/g)].map((m) => Number(m[1]));
    assert.equal(lineMatches.length, 6);
    assert.equal(money(lineMatches.reduce((s, v) => s + v, 0)), 3.03);
  }

  // 5. Explicit On still produces per-line rounding (0.51 x 5 + 0.50 = 3.05, total 63.55)
  setLineVatChoice(true);
  assert.deepEqual(documentVat(FZ_LINES, 0, "STANDARD", "sale"), {
    subtotal: 60.5,
    vatAmount: 3.05,
    totalAmount: 63.55,
  });
});

test("Fix 481: issued/saved invoices keep their stored VAT untouched under the new Off default", async () => {
  setActiveRegime("AE");
  setLineVatChoice(null);
  const { db, sql } = newDb();
  await db.exec("create table settings (id text primary key, place_of_supply boolean not null default false, vat_line_rounding boolean); insert into settings (id) values ('company')");
  for (const t of ["invoices", "proformas", "quotations", "purchases"]) {
    await db.exec(`create table ${t} (id text primary key, invoice_date date, vat_kind text default 'STANDARD', vat_amount double precision, discount double precision default 0, vat_rate_pct double precision)`);
  }
  for (const [t, fk] of [["invoice_items", "invoice_id"], ["proforma_items", "proforma_id"], ["quotation_items", "quotation_id"], ["purchase_items", "purchase_id"], ["purchase_order_items", "po_id"]]) {
    await db.exec(`create table ${t} (id text primary key, ${fk} text, amount double precision, vat_amount double precision, tax_rate_value double precision, sort_order integer default 0)`);
  }
  await db.exec("create table developer_errors (id text primary key, created_at timestamptz not null default now(), source text, message text, detail text)");
  await ensureTaxEngineTables(sql);

  // Previously saved under On: 5 x 0.51 + 0.50 = 3.05, total 63.55
  await db.exec("insert into invoices values ('inv49', '2026-11-24', 'STANDARD', 3.05, 0, 5)");
  for (let i = 0; i < 6; i += 1) {
    const amt = i < 5 ? 10.1 : 10.0;
    const vat = i < 5 ? 0.51 : 0.5;
    await db.exec(`insert into invoice_items values ('l${i}', 'inv49', ${amt}, ${vat}, 5, ${i})`);
  }

  const unchanged = FZ_LINES.map((l) => ({ amount: l.amount, vatAmount: 0, taxRateId: "tax-vat5" }));
  const kept = await applyLineTaxes(sql, unchanged, { percent: 5, taxRateId: "tax-vat5", taxName: "VAT@5%", kind: "STANDARD" }, 0, "sale", { saved: { table: "invoices", id: "inv49" } });
  assert.deepEqual([kept.vatAmount, kept.totalAmount], [3.05, 63.55]);
  assert.deepEqual(unchanged.map((i) => i.vatAmount), [0.51, 0.51, 0.51, 0.51, 0.51, 0.5]);

  await refreshDocumentTax(sql, "invoice", "inv49");
  const head = (await db.query<{ amount: number }>("select amount from document_tax where doc_id = 'inv49' and line_id is null")).rows[0];
  assert.equal(head.amount, 3.05);
});

test("Fix 481: the desktop switch defaults vatLine to Off", async () => {
  // Community Edition: there is no licence admin page (licensing/ is not in this repository).
  const { db, q } = newDb();
  await db.exec("create table settings (id text primary key, company_name text); insert into settings values ('company', 'Example Water')");
  const deps = {
    registry: { companies: [{ id: "cw", name: "Example Water", country: "AE", path: "companies/cw/pgdata" }] },
    companyDir: () => "/tmp/nonexistent-cw-fix481",
    openDir: "/tmp/nonexistent-cw-fix481",
    query: q,
  };
  assert.deepEqual(await vatLineState(deps), { "vatLine.cw": "off Example Water" });
  assert.equal(await writeOpenVatLine(q, false), "already");
  assert.equal(await writeOpenVatLine(q, true), "done");
  assert.equal((await q("select vat_line_rounding from settings"))[0].vat_line_rounding, true);
});
