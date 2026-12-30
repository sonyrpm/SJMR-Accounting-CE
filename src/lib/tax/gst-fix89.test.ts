/**
 * Fix 89 (audit of the India GST section): credit notes by rate group, discount on rate-0 lines, reverse-charge sales,
 * POS pricing, state / component consistency, status lists, equal CGST and SGST on notes. Real code, PGlite books.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { afterEach } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { ensureTaxEngineTables } from "../../../desktop/feature-schema.mjs";
import { withTx } from "../app-db.ts";
import { computeDocumentTax } from "./engine.ts";
import { setActiveRegime } from "./meta.ts";
import { refreshDocumentTax, saveNoteTax } from "./document-tax.ts";
import { documentIssues } from "./gst-integrity-db.ts";
import { loadGstData } from "./gst-data.ts";
import { planGstNote } from "./gst-note.ts";
import { noteTaxPlan } from "../gst-context.ts";
import { buildGstr1, buildGstr3b, type GstSaleDoc } from "./packs/in/gstr.ts";
import { irnProblems, type IrnInput } from "./packs/in/irn.ts";

// Keep disposable database lifetimes bounded to the test that created them.
const testDatabases = new Set<PGlite>();
function testDatabase() {
  const db = new PGlite();
  testDatabases.add(db);
  return db;
}
afterEach(async () => {
  const databases = [...testDatabases];
  testDatabases.clear();
  const results = await Promise.allSettled(databases.map((db) => db.close()));
  const errors: unknown[] = [];
  for (const result of results) if (result.status === "rejected") errors.push(result.reason);
  if (errors.length) throw new AggregateError(errors, "Test database cleanup failed");
});

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function asSql(db: PGlite): Sql {
  return {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      const result = await db.query<T>(text, params);
      return result.rows;
    },
  } as unknown as Sql;
}

/** A small India company: state 27, customers in 27 and 29, a Chandigarh (04) place for UTGST. */
async function books(companyState = "27") {
  const db = testDatabase();
  await db.exec(`
    create table settings (id text primary key, company_name text, legal_name text, vat_trn text, state_code text, address text, city text, pincode text);
    insert into settings values ('company', 'G India', 'G India Pvt', '27AAPFU0939F1ZV', '${companyState}', 'a', 'c', '400001');
    create table places_of_supply (id text primary key, name text, code text, is_default boolean default false, is_active boolean default true, sort_order integer default 0);
    insert into places_of_supply (id, name, code) values ('p27', 'Maharashtra', '27'), ('p29', 'Karnataka', '29'), ('p04', 'Chandigarh', '04');
    create table customers (id text primary key, name text, trn text, place_of_supply_id text);
    insert into customers values ('c1', 'Buyer One', '29AAACH7409R1ZX', 'p29');
    create table suppliers (id text primary key, name text, trn text, place_of_supply_id text);
    insert into suppliers values ('s1', 'Supplier One', '29AAACH7409R1ZX', 'p29');
    create table items (id text primary key, hsn_code text, unit text, is_service boolean default false);
    insert into items values ('it1', '100630', 'KG', false), ('it2', '100640', 'KG', false);
    create table invoices (id text primary key, invoice_no text, invoice_date date, customer_id text, place_of_supply_id text, subtotal double precision default 0, discount double precision default 0,
      vat_amount double precision default 0, total_amount double precision default 0, round_off_amount double precision default 0, vat_kind text default 'STANDARD', vat_rate_pct double precision, status text default 'PAID', supply_type text);
    create table invoice_items (id text primary key, invoice_id text, item_id text, description text, quantity double precision default 1, unit_label text, amount double precision, vat_amount double precision default 0, tax_rate_value double precision, sort_order integer default 0);
    create table purchases (id text primary key, purchase_no text, supplier_inv_no text, purchase_date date, supplier_id text, subtotal double precision default 0, discount double precision default 0,
      vat_amount double precision default 0, total_amount double precision default 0, round_off_amount double precision default 0, vat_kind text default 'STANDARD', vat_rate_pct double precision, status text default 'OPEN', itc_blocked boolean);
    create table purchase_items (id text primary key, purchase_id text, amount double precision, vat_amount double precision default 0, tax_rate_value double precision, sort_order integer default 0);
    create table credit_notes (id text primary key, credit_note_no text, credit_date date, customer_id text, invoice_id text, amount double precision, vat_amount double precision default 0, round_off_amount double precision default 0, place_of_supply_id text);
    create table debit_notes (id text primary key, debit_note_no text, debit_date date, supplier_id text, purchase_id text, amount double precision, vat_amount double precision default 0, round_off_amount double precision default 0);
    create table developer_errors (id text primary key, created_at timestamptz not null default now(), source text, message text, detail text);
  `);
  await ensureTaxEngineTables(asSql(db));
  return db;
}

type L = { amount: number; ratePct: number };
/** Save an India invoice the way the program does: totals from the engine, then the tax detail rows through the real writer. */
async function saveInvoice(db: PGlite, id: string, lines: L[], o: { place?: string; discount?: number; kind?: string; round?: number; no?: string; writeRows?: boolean } = {}) {
  const sql = asSql(db);
  const place = o.place ?? "p29";
  const code = (await db.query<{ code: string }>("select code from places_of_supply where id = $1", [place])).rows[0].code;
  const origin = (await db.query<{ state_code: string }>("select state_code from settings")).rows[0].state_code;
  const kind = o.kind ?? "STANDARD";
  const r = computeDocumentTax({ regime: "", docType: "invoice", role: "sale", date: "2026-10-05", kind, discount: o.discount ?? 0, lines, placeOfSupply: code, originPlace: origin });
  const subtotal = lines.reduce((a, l) => a + l.amount, 0);
  const round = o.round ?? 0;
  await db.query(
    "insert into invoices (id, invoice_no, invoice_date, customer_id, place_of_supply_id, subtotal, discount, vat_amount, total_amount, round_off_amount, vat_kind, vat_rate_pct) values ($1,$2,'2026-10-05','c1',$3,$4,$5,$6,$7,$8,$9,$10)",
    [id, o.no ?? `INV-${id}`, place, subtotal, o.discount ?? 0, r.taxTotal, Math.round((r.total + round) * 100) / 100, round, kind, lines[0]?.ratePct ?? 0],
  );
  for (let i = 0; i < lines.length; i += 1) {
    const lineTax = r.lines[i].taxes.reduce((a, t) => a + t.amount, 0);
    await db.query("insert into invoice_items (id, invoice_id, item_id, description, quantity, amount, vat_amount, tax_rate_value, sort_order) values ($1,$2,'it' || ($6::int + 1)::text,'Rice',1,$3,$4,$5,$6)", [`${id}-l${i}`, id, lines[i].amount, Math.round(lineTax * 100) / 100, lines[i].ratePct, i]);
  }
  if (o.writeRows !== false) await refreshDocumentTax(sql, "invoice", id);
  return r;
}

const inIndia = async (fn: () => Promise<void>) => {
  setActiveRegime("IN");
  try {
    await fn();
  } finally {
    setActiveRegime("");
  }
};

/** Save a credit note the way saveCreditNote does: plan by rate group, post-able components, rows through the real writer. */
async function saveCreditNote(db: PGlite, id: string, o: { invoiceId: string; amount: number; place: string; returned?: { itemId: string; quantity: number }[]; round?: number }) {
  const sql = asSql(db);
  const round = o.round ?? 0;
  const first = await noteTaxPlan(sql, { side: "sale", linkedId: o.invoiceId, amount: o.amount, returned: o.returned, placeId: o.place });
  assert.ok(first);
  const vat = first!.vat;
  const net = Math.round((o.amount - vat - round) * 100) / 100;
  const plan = await noteTaxPlan(sql, { side: "sale", linkedId: o.invoiceId, amount: o.amount, net, returned: o.returned, vat, placeId: o.place });
  await db.query("insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, round_off_amount, place_of_supply_id) values ($1,$2,'2026-10-06','c1',$3,$4,$5,$6,$7)", [id, `CN-${id}`, o.invoiceId, o.amount, vat, round, o.place]);
  await withTx(sql, async () => saveNoteTax(sql, "credit_note", id, plan!.legacy ? plan!.components : plan!.rows, net));
  return { vat, net, plan: plan! };
}

test("a note's tax by rate group: returned lines of the 18% item only give 18% tax (not a blend over both items)", () => {
  const lines = [
    { itemId: "A", quantity: 1, taxable: 1000, tax: 50, ratePct: 5 },
    { itemId: "B", quantity: 1, taxable: 1000, tax: 180, ratePct: 18 },
  ];
  const plan = planGstNote({ amount: 590, side: "sale", mode: "inter", linkedLines: lines, returned: [{ itemId: "B", quantity: 0.5 }], defaultRatePct: 18 });
  assert.equal(plan.basis, "lines");
  assert.equal(plan.vat, 90);
  assert.deepEqual(plan.rows.map((r) => [r.component, r.rate, r.taxable, r.amount]), [["IGST", 18, 500, 90]]);
  // no returned lines: the whole amount follows both rate groups in proportion to what was sold
  const blend = planGstNote({ amount: 1115, side: "sale", mode: "intra-sgst", linkedLines: lines, defaultRatePct: 18 });
  assert.equal(blend.basis, "linked");
  assert.deepEqual(blend.rows.map((r) => [r.component, r.rate]), [["CGST", 2.5], ["SGST", 2.5], ["CGST", 9], ["SGST", 9]]);
  assert.equal(blend.rows.reduce((a, r) => a + r.amount, 0), blend.vat);
  // an unlinked note uses the default rate
  const plain = planGstNote({ amount: 118, side: "sale", mode: "inter", defaultRatePct: 18 });
  assert.deepEqual([plain.vat, plain.rows.length], [18, 1]);
});

test("intra-state notes: CGST and SGST are always equal, whatever the odd paisa", () => {
  for (const amount of [1.01, 2.03, 117.99, 118.01, 1234.57, 0.07]) {
    const plan = planGstNote({ amount, side: "sale", mode: "intra-sgst", defaultRatePct: 18 });
    const cg = plan.rows.filter((r) => r.component === "CGST").reduce((a, r) => a + r.amount, 0);
    const sg = plan.rows.filter((r) => r.component === "SGST").reduce((a, r) => a + r.amount, 0);
    assert.equal(cg, sg, `amount ${amount}`);
    assert.ok(Math.abs(plan.vat - amount * 0.18 / 1.18) <= 0.011, `amount ${amount}: vat ${plan.vat}`);
  }
  const ut = planGstNote({ amount: 118, side: "purchase", mode: "intra-utgst", defaultRatePct: 18 });
  assert.deepEqual(ut.rows.map((r) => [r.component, r.direction, r.amount]), [["CGST", "INPUT", 9], ["UTGST", "INPUT", 9]]);
});

test("REPRODUCTION: mixed-rate invoice, credit note for the 18% item only: returns, HSN table and the note's own check all agree", async () => {
  await inIndia(async () => {
    const db = await books();
    const lines = [{ amount: 1000, ratePct: 5 }, { amount: 1000, ratePct: 18 }];
    await saveInvoice(db, "i1", lines, { place: "p29" });
    const cn = await saveCreditNote(db, "cn1", { invoiceId: "i1", amount: 590, place: "p29", returned: [{ itemId: "it2", quantity: 0.5 }] });
    assert.deepEqual([cn.vat, cn.net], [90, 500]);
    const sql = asSql(db);
    assert.deepEqual(await documentIssues(sql, "credit_note", "cn1"), []);
    const data = await loadGstData(sql, "2026-10-01", "2026-10-31");
    const crn = data.sales.find((d) => d.kind === "CRN")!;
    assert.deepEqual(crn.lines.map((l) => [l.hsn, l.ratePct, l.taxable, l.igst]), [["100640", 18, 500, 90]], "the note is reported at 18% only");
    const g1 = buildGstr1({ gstin: "27AAPFU0939F1ZV", stateCode: "27", from: "2026-10-01", to: "2026-10-31", docs: data.sales });
    const note = g1.cdnr[0].nt[0];
    assert.deepEqual(note.itms.map((x) => [x.itm_det.rt, x.itm_det.txval, x.itm_det.iamt]), [[18, 500, 90]]);
    const hsn18 = g1.hsn.find((h) => h.hsn_sc === "100640")!;
    assert.deepEqual([hsn18.txval, hsn18.iamt], [500, 90], "HSN table: sold 1000 / 180 less returned 500 / 90");
    const hsn5 = g1.hsn.find((h) => h.hsn_sc === "100630")!;
    assert.deepEqual([hsn5.txval, hsn5.iamt], [1000, 50], "the 5% item is untouched");
  });
});

test("a credit note with no returned lines on a mixed invoice follows both rates; intra-state halves are equal and the note validates", async () => {
  await inIndia(async () => {
    const db = await books();
    await saveInvoice(db, "i1", [{ amount: 1000, ratePct: 5 }, { amount: 1000, ratePct: 18 }], { place: "p27" });
    const cn = await saveCreditNote(db, "cn1", { invoiceId: "i1", amount: 1115, place: "p27" });
    const rows = (await db.query<Record<string, unknown>>("select component, rate, taxable, amount from document_tax where doc_type = 'credit_note' and doc_id = 'cn1' order by rate, component")).rows;
    assert.equal(rows.length, 4);
    for (let i = 0; i < rows.length; i += 2) assert.equal(rows[i].amount, rows[i + 1].amount, "CGST = SGST in each group");
    assert.equal(rows.reduce((a, r) => a + Number(r.amount), 0), cn.vat);
    assert.deepEqual(await documentIssues(asSql(db), "credit_note", "cn1"), []);
    const data = await loadGstData(asSql(db), "2026-10-01", "2026-10-31");
    const crn = data.sales.find((d) => d.kind === "CRN")!;
    assert.deepEqual(crn.lines.map((l) => l.ratePct).sort((a, b) => a - b), [5, 18]);
    assert.equal(Math.round(crn.lines.reduce((a, l) => a + l.taxable, 0) * 100) / 100, cn.net);
  });
});

test("an exempt invoice with a document discount reports the discounted value (900, not 1000) in the nil table and 3B", async () => {
  await inIndia(async () => {
    const db = await books();
    await saveInvoice(db, "e1", [{ amount: 1000, ratePct: 0 }], { place: "p29", kind: "EXEMPT", discount: 100 });
    const data = await loadGstData(asSql(db), "2026-10-01", "2026-10-31");
    assert.equal(data.sales[0].lines[0].taxable, 900);
    const g1 = buildGstr1({ gstin: "27AAPFU0939F1ZV", stateCode: "27", from: "2026-10-01", to: "2026-10-31", docs: data.sales });
    assert.deepEqual(g1.nil, [{ sply_ty: "INTRB2B", expt_amt: 900, nil_amt: 0, ngsup_amt: 0 }]);
    const g3 = buildGstr3b({ stateCode: "27", from: "2026-10-01", to: "2026-10-31", sales: data.sales, purchases: data.purchases });
    assert.equal(g3.nilExempt.txval, 900);
  });
});

test("a rate-0 line inside a taxed, discounted invoice also carries its share of the discount", async () => {
  await inIndia(async () => {
    const db = await books();
    await saveInvoice(db, "m1", [{ amount: 1000, ratePct: 18 }, { amount: 1000, ratePct: 0 }], { place: "p29", discount: 200 });
    const data = await loadGstData(asSql(db), "2026-10-01", "2026-10-31");
    const taxable = data.sales[0].lines.map((l) => l.taxable);
    assert.deepEqual(taxable, [900, 900]);
  });
});

test("a reverse-charge sale is reported with the reverse-charge flag, never as nil rated, and stays out of 3.1(a) and 3.1(c)", () => {
  const doc: GstSaleDoc = {
    kind: "INV", number: "R1", date: "2026-10-05", value: 1000, buyerGstin: "29AAACH7409R1ZX", buyerName: "B", placeOfSupply: "29", reverseCharge: true, taxKind: "REVERSE",
    lines: [{ hsn: "100630", description: "x", unit: "KG", qty: 1, ratePct: 0, taxable: 1000, igst: 0, cgst: 0, sgst: 0 }],
  };
  const g1 = buildGstr1({ gstin: "27AAPFU0939F1ZV", stateCode: "27", from: "2026-10-01", to: "2026-10-31", docs: [doc] });
  assert.equal(g1.b2b[0].inv[0].rchrg, "Y");
  assert.deepEqual(g1.nil, []);
  assert.ok(g1.warnings.some((w) => /reverse charge/.test(w)));
  const g3 = buildGstr3b({ stateCode: "27", from: "2026-10-01", to: "2026-10-31", sales: [doc], purchases: [] });
  assert.equal(g3.nilExempt.txval, 0);
  assert.equal(g3.outward.txval, 0);
});

test("zero-rated (export / SEZ) supplies are in the HSN table, and still warned about for the export table", () => {
  const doc: GstSaleDoc = {
    kind: "INV", number: "Z1", date: "2026-10-05", value: 500, buyerGstin: "", buyerName: "B", placeOfSupply: "96", reverseCharge: false, taxKind: "ZERO",
    lines: [{ hsn: "100630", description: "x", unit: "KG", qty: 5, ratePct: 0, taxable: 500, igst: 0, cgst: 0, sgst: 0 }],
  };
  const g1 = buildGstr1({ gstin: "27AAPFU0939F1ZV", stateCode: "27", from: "2026-10-01", to: "2026-10-31", docs: [doc] });
  assert.deepEqual(g1.hsn.map((h) => [h.hsn_sc, h.txval]), [["100630", 500]]);
  assert.ok(g1.warnings.some((w) => /zero-rated/.test(w)));
});

test("the tax type must fit the two states: IGST on an own-state invoice, and CGST / SGST on another state's, are blocked", async () => {
  await inIndia(async () => {
    const db = await books();
    await saveInvoice(db, "i1", [{ amount: 100, ratePct: 18 }], { place: "p29" }); // IGST
    assert.deepEqual(await documentIssues(asSql(db), "invoice", "i1"), []);
    await db.query("update invoices set place_of_supply_id = 'p27' where id = 'i1'"); // now the company's own state
    const issues = await documentIssues(asSql(db), "invoice", "i1");
    assert.ok(issues.some((i) => i.code === "CLASSIFICATION" && /need CGST \+ SGST; the saved tax rows are IGST/.test(i.reason)), JSON.stringify(issues));
    await saveInvoice(db, "i2", [{ amount: 100, ratePct: 18 }], { place: "p27" }); // CGST + SGST
    await db.query("update invoices set place_of_supply_id = 'p29' where id = 'i2'");
    assert.ok((await documentIssues(asSql(db), "invoice", "i2")).some((i) => /need IGST/.test(i.reason)));
  });
});

test("a credit note must carry the components of the invoice it corrects", async () => {
  await inIndia(async () => {
    const db = await books();
    await saveInvoice(db, "i1", [{ amount: 100, ratePct: 18 }], { place: "p29" }); // IGST
    await db.query("insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, place_of_supply_id) values ('cn1','CN1','2026-10-06','c1','i1',118,18,'p29')");
    const sql = asSql(db);
    const wrong = [
      { component: "CGST", direction: "OUTPUT", amount: 9, rate: 9, taxable: 100 }, { component: "SGST", direction: "OUTPUT", amount: 9, rate: 9, taxable: 100 },
    ];
    // the writer refuses it inside the save transaction ...
    await assert.rejects(withTx(sql, async () => saveNoteTax(sql, "credit_note", "cn1", wrong, 100)), /the invoice it corrects was taxed IGST/);
    // ... and the read check still finds it if such rows were ever there
    for (const r of wrong) await db.query("insert into document_tax (id, doc_type, doc_id, line_id, component, direction, rate, taxable, amount, kind, recoverable, pack_version) values ($1,'credit_note','cn1',null,$2,'OUTPUT',9,100,9,'STANDARD',true,'v')", [`x-${r.component}`, r.component]);
    const issues = await documentIssues(sql, "credit_note", "cn1");
    assert.ok(issues.some((i) => /the invoice it corrects was taxed IGST/.test(i.reason)), JSON.stringify(issues));
  });
});

test("a note's CGST and SGST rows must be equal; a note saved before Fix 89 (no rate) still validates as before", async () => {
  await inIndia(async () => {
    const db = await books();
    await saveInvoice(db, "i1", [{ amount: 100, ratePct: 18 }], { place: "p27" });
    await db.query("insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, place_of_supply_id) values ('cn1','CN1','2026-10-06','c1','i1',118.01,18.01,'p27')");
    const sql = asSql(db);
    const odd = [
      { component: "CGST", direction: "OUTPUT", amount: 9.01, rate: 9, taxable: 100 }, { component: "SGST", direction: "OUTPUT", amount: 9, rate: 9, taxable: 100 },
    ];
    await assert.rejects(withTx(sql, async () => saveNoteTax(sql, "credit_note", "cn1", odd, 100)), /must be equal/);
    // the Fix 88 shape: no rate, each row carries the note's whole net
    await db.query("insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, place_of_supply_id) values ('cn2','CN2','2026-10-06','c1','i1',118,18,'p27')");
    await withTx(sql, async () => saveNoteTax(sql, "credit_note", "cn2", [{ component: "CGST", direction: "OUTPUT", amount: 9 }, { component: "SGST", direction: "OUTPUT", amount: 9 }], 100));
    assert.deepEqual(await documentIssues(sql, "credit_note", "cn2"), []);
  });
});

test("the returns leave out exactly the documents the integrity check skips: cancelled, void and reversed", async () => {
  await inIndia(async () => {
    const db = await books();
    await saveInvoice(db, "i1", [{ amount: 100, ratePct: 18 }], { place: "p29", no: "LIVE-1" });
    for (const [id, status] of [["v1", "VOID"], ["v2", "REVERSED"], ["v3", "CANCELLED"]]) {
      await db.query("insert into invoices (id, invoice_no, invoice_date, customer_id, place_of_supply_id, subtotal, vat_amount, total_amount, status) values ($1,$1,'2026-10-06','c1','p29',500,90,590,$2)", [id, status]);
    }
    const data = await loadGstData(asSql(db), "2026-10-01", "2026-10-31");
    assert.deepEqual(data.sales.map((d) => d.number), ["LIVE-1"]);
    assert.equal(data.cancelled, 3);
  });
});

test("a taxed invoice line with no HSN / SAC is warned about in the returns", async () => {
  await inIndia(async () => {
    const db = await books();
    await db.query("insert into items values ('it9', '', 'KG', false)");
    await saveInvoice(db, "i1", [{ amount: 100, ratePct: 18 }], { place: "p29" });
    await db.query("update invoice_items set item_id = 'it9' where invoice_id = 'i1'");
    const data = await loadGstData(asSql(db), "2026-10-01", "2026-10-31");
    assert.ok(data.warnings.some((w) => /no HSN \/ SAC/.test(w)), JSON.stringify(data.warnings));
  });
});

test("e-invoice: a buyer GSTIN of another state than the buyer's state is refused before the portal does", () => {
  const input: IrnInput = {
    docType: "INV", number: "2026/0002", date: "2026-10-11", reverseCharge: false,
    seller: { gstin: "27AAPFU0939F1ZV", name: "G India Ltd", address: "a", city: "Mumbai", pin: "400001", stateCode: "27" },
    buyer: { gstin: "29AAACH7409R1ZX", name: "Buyer Ltd", address: "a", city: "Mumbai", pin: "400001", stateCode: "27", placeOfSupply: "27" },
    items: [{ description: "Item x", isService: false, hsn: "100630", qty: 1, unit: "KG", unitPrice: 100, gross: 100, discount: 0, taxable: 100, ratePct: 18, igst: 0, cgst: 9, sgst: 9 }],
    roundOff: 0,
  };
  assert.ok(irnProblems(input).some((p) => /GSTIN does not belong to the buyer's State/.test(p)));
  assert.deepEqual(irnProblems({ ...input, buyer: { ...input.buyer, stateCode: "29", placeOfSupply: "29" }, items: [{ ...input.items[0], igst: 18, cgst: 0, sgst: 0 }] }), []);
});

test("wiring: POS prices with the document's states; the e-invoice refuses non-standard kinds; credit notes read stored groups", () => {
  assert.ok(read("src/lib/server/pos.ts").includes('await saleTaxOpts(sql, "invoices", ""'));
  assert.ok(read("src/lib/server/gst-returns.ts").includes("export / SEZ, exempt and reverse-charge e-invoices are not built"));
  assert.ok(read("src/lib/server/gst-returns.ts").includes("stored.groups ? noteLinesFromGroups"));
  assert.ok(read("src/lib/tax/gst-data.ts").includes("comps.groups ? noteLinesFromGroups"));
  assert.ok(read("src/lib/server/note-vat.ts").includes("noteTaxPlan(sql, { side: input.side"));
});
