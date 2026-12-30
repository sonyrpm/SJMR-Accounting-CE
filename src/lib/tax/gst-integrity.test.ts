import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { afterEach } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "../db.ts";
import { ensureTaxEngineTables } from "../../../desktop/feature-schema.mjs";
import { BACKUP_TABLES } from "../data-class.ts";
import { withTx } from "../app-db.ts";
import { computeDocumentTax } from "./engine.ts";
import { setActiveRegime } from "./meta.ts";
import { deleteDocumentTax, deleteNoteTax, refreshDocumentTax, saveNoteTax } from "./document-tax.ts";
import { blockedMessage, minor, validateDocumentTax, type CheckDoc, type TaxRowIn } from "./gst-integrity.ts";
import { documentIssues, GstBlockedError, scopeIssues } from "./gst-integrity-db.ts";
import { loadGstData } from "./gst-data.ts";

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

/** Make every insert into document_tax fail, as a real write failure would (a check constraint cannot be added once rows exist). */
async function failInserts(db: PGlite, on: boolean) {
  if (!on) {
    await db.query("drop trigger if exists fail_dt on document_tax");
    return;
  }
  await db.query("create or replace function fail_dt() returns trigger as $$ begin raise exception 'tax detail write refused'; end $$ language plpgsql");
  await db.query("create trigger fail_dt before insert on document_tax for each row execute function fail_dt()");
}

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
    insert into items values ('it1', '100630', 'KG', false);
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
    await db.query("insert into invoice_items (id, invoice_id, item_id, description, quantity, amount, vat_amount, tax_rate_value, sort_order) values ($1,$2,'it1','Rice',1,$3,$4,$5,$6)", [`${id}-l${i}`, id, lines[i].amount, Math.round(lineTax * 100) / 100, lines[i].ratePct, i]);
  }
  if (o.writeRows !== false) await refreshDocumentTax(sql, "invoice", id);
  return r;
}

const rowsOf = async (db: PGlite, type: string, id: string) => (await db.query<Record<string, unknown>>("select * from document_tax where doc_type = $1 and doc_id = $2 order by line_id nulls first, component, direction", [type, id])).rows;
const codes = (issues: { code: string }[]) => [...new Set(issues.map((i) => i.code))].sort();

test("valid intra-state invoice: net 100, GST 18 = CGST 9 + SGST 9, total 118; journal-side numbers and rows agree", async () => {
  setActiveRegime("IN");
  try {
    const db = await books();
    await saveInvoice(db, "i1", [{ amount: 100, ratePct: 18 }], { place: "p27" });
    const rows = await rowsOf(db, "invoice", "i1");
    assert.deepEqual(rows.filter((r) => r.line_id == null).map((r) => [r.component, r.amount]), [["CGST", 9], ["SGST", 9]]);
    const inv = (await db.query<Record<string, number>>("select vat_amount, total_amount from invoices where id = 'i1'")).rows[0];
    assert.deepEqual([inv.vat_amount, inv.total_amount], [18, 118]);
    assert.deepEqual(await documentIssues(asSql(db), "invoice", "i1"), []);
    const scope = await scopeIssues(asSql(db), "2026-10-01", "2026-10-31");
    assert.deepEqual(scope.issues, []);
    assert.equal(scope.checked, 1);
  } finally {
    setActiveRegime("");
  }
});

test("valid inter-state invoice (IGST 18) and valid UTGST invoice (CGST + UTGST, both kept)", async () => {
  setActiveRegime("IN");
  try {
    const db = await books();
    await saveInvoice(db, "i1", [{ amount: 100, ratePct: 18 }], { place: "p29" });
    assert.deepEqual((await rowsOf(db, "invoice", "i1")).filter((r) => r.line_id == null).map((r) => [r.component, r.amount]), [["IGST", 18]]);
    assert.deepEqual(await documentIssues(asSql(db), "invoice", "i1"), []);
    const ut = await books("04");
    await saveInvoice(ut, "u1", [{ amount: 100, ratePct: 18 }], { place: "p04" });
    assert.deepEqual((await rowsOf(ut, "invoice", "u1")).filter((r) => r.line_id == null).map((r) => [r.component, r.amount]), [["CGST", 9], ["UTGST", 9]]);
    assert.deepEqual(await documentIssues(asSql(ut), "invoice", "u1"), [], "the second component is neither lost nor duplicated");
  } finally {
    setActiveRegime("");
  }
});

test("REPRODUCTION: a saved invoice (taxable 100, GST 18, total 118) whose component rows are gone is blocked, never read as zero tax", async () => {
  setActiveRegime("IN");
  try {
    const db = await books();
    await saveInvoice(db, "i1", [{ amount: 100, ratePct: 18 }], { place: "p27" });
    await db.query("delete from document_tax where doc_id = 'i1'");
    const issues = await documentIssues(asSql(db), "invoice", "i1");
    assert.ok(issues.some((i) => i.code === "MISSING_TAX" && i.expected === 18 && i.actual === 0), JSON.stringify(issues));
    // the return data path refuses; the old loader would have produced taxable 100, rate 0, no components
    await assert.rejects(loadGstData(asSql(db), "2026-10-01", "2026-10-31"), (e: unknown) => e instanceof GstBlockedError && /GST output blocked: 1 document has incomplete/.test((e as Error).message) && /Saved GST: ?18|GST 18\.00/.test((e as Error).message));
  } finally {
    setActiveRegime("");
  }
});

test("one component removed, one line's rows removed, duplicate rows, wrong doc_id, wrong direction: each blocks and names the problem", async () => {
  setActiveRegime("IN");
  try {
    const mk = async () => {
      const db = await books();
      await saveInvoice(db, "i1", [{ amount: 100, ratePct: 18 }, { amount: 200, ratePct: 5 }], { place: "p27" });
      assert.deepEqual(await documentIssues(asSql(db), "invoice", "i1"), []);
      return db;
    };
    let db = await mk();
    await db.query("delete from document_tax where doc_id = 'i1' and component = 'SGST'");
    let issues = await documentIssues(asSql(db), "invoice", "i1");
    assert.ok(issues.some((i) => i.code === "PARTIAL_TAX"), "the missing SGST leaves CGST alone");
    assert.ok(issues.some((i) => i.code === "TOTAL_MISMATCH"));

    db = await mk();
    await db.query("delete from document_tax where line_id = 'i1-l1'");
    issues = await documentIssues(asSql(db), "invoice", "i1");
    const lineIssue = issues.find((i) => i.code === "MISSING_TAX" && i.lineId === "i1-l1");
    assert.ok(lineIssue, "the affected line is identified");
    assert.equal(lineIssue.number, "INV-i1");

    db = await mk();
    await db.query("insert into document_tax (id, doc_type, doc_id, line_id, component, direction, rate, taxable, amount) select 'dup', doc_type, doc_id, line_id, component, direction, rate, taxable, amount from document_tax where line_id = 'i1-l0' and component = 'CGST'");
    issues = await documentIssues(asSql(db), "invoice", "i1");
    assert.deepEqual(codes(issues), ["DUPLICATE_ROWS"]);

    db = await mk();
    await db.query("update document_tax set doc_id = 'other' where line_id = 'i1-l0' and component = 'SGST'");
    issues = await documentIssues(asSql(db), "invoice", "i1");
    assert.ok(issues.some((i) => i.code === "FOREIGN_ROWS"), "a row that points at this line but another document is reported, not added in");
    assert.ok(issues.length > 1);

    db = await mk();
    await db.query("update document_tax set direction = 'INPUT' where line_id = 'i1-l0'");
    issues = await documentIssues(asSql(db), "invoice", "i1");
    assert.ok(issues.some((i) => i.code === "CLASSIFICATION"));
    assert.ok(issues.some((i) => i.code === "MISSING_TAX"), "the output rows are then missing");
  } finally {
    setActiveRegime("");
  }
});

test("header right but a line wrong, and line right but header wrong: both directions are detected", async () => {
  setActiveRegime("IN");
  try {
    const db = await books();
    await saveInvoice(db, "i1", [{ amount: 100, ratePct: 18 }, { amount: 200, ratePct: 18 }], { place: "p27" });
    await db.query("update document_tax set amount = amount + 0.01 where line_id = 'i1-l0' and component = 'CGST'");
    let issues = await documentIssues(asSql(db), "invoice", "i1");
    assert.ok(issues.some((i) => i.code === "TOTAL_MISMATCH" && i.lineId === "i1-l0"));
    assert.ok(issues.some((i) => i.code === "TOTAL_MISMATCH" && /header rows/.test(i.reason)), "the header no longer agrees with the lines either");
    await db.query("update document_tax set amount = amount - 0.01 where line_id = 'i1-l0' and component = 'CGST'");
    assert.deepEqual(await documentIssues(asSql(db), "invoice", "i1"), []);
    await db.query("update document_tax set amount = amount + 0.01 where line_id is null and component = 'SGST'");
    issues = await documentIssues(asSql(db), "invoice", "i1");
    assert.ok(issues.some((i) => /header rows/.test(i.reason)), "line rows right, header wrong");
  } finally {
    setActiveRegime("");
  }
});

test("a genuine exempt / zero-rated document passes; a taxable-looking one with no rows does not", async () => {
  setActiveRegime("IN");
  try {
    const db = await books();
    await saveInvoice(db, "e1", [{ amount: 100, ratePct: 0 }], { place: "p27", kind: "EXEMPT" });
    assert.deepEqual(await documentIssues(asSql(db), "invoice", "e1"), []);
    await saveInvoice(db, "z1", [{ amount: 100, ratePct: 0 }], { place: "p29", kind: "ZERO" });
    assert.deepEqual(await documentIssues(asSql(db), "invoice", "z1"), []);
    // a standard invoice whose saved rate is 18 and whose saved GST is 0 with no rows is NOT a zero-tax sale
    await db.query("insert into invoices (id, invoice_no, invoice_date, customer_id, place_of_supply_id, subtotal, vat_amount, total_amount, vat_kind) values ('x1','INV-x1','2026-10-06','c1','p27',100,0,100,'STANDARD')");
    await db.query("insert into invoice_items (id, invoice_id, amount, vat_amount, tax_rate_value) values ('x1-l0','x1',100,0,18)");
    const issues = await documentIssues(asSql(db), "invoice", "x1");
    assert.ok(issues.some((i) => i.code === "MISSING_TAX" && i.lineId === "x1-l0"));
    // and a standard line saved with rate 0 and no rows is a real nil-rated line
    await db.query("insert into invoices (id, invoice_no, invoice_date, customer_id, place_of_supply_id, subtotal, vat_amount, total_amount, vat_kind) values ('n1','INV-n1','2026-10-07','c1','p27',100,0,100,'STANDARD')");
    await db.query("insert into invoice_items (id, invoice_id, amount, vat_amount, tax_rate_value) values ('n1-l0','n1',100,0,0)");
    assert.deepEqual(await documentIssues(asSql(db), "invoice", "n1"), []);
  } finally {
    setActiveRegime("");
  }
});

test("mixed rates + discount + round-off: each line's taxable base counted once, everything reconciles", async () => {
  setActiveRegime("IN");
  try {
    const db = await books();
    const r = await saveInvoice(db, "m1", [{ amount: 333.33, ratePct: 5 }, { amount: 666.67, ratePct: 18 }, { amount: 50, ratePct: 12 }], { place: "p27", discount: 31.1, round: -0.04 });
    assert.deepEqual(await documentIssues(asSql(db), "invoice", "m1"), []);
    const rows = await rowsOf(db, "invoice", "m1");
    const base = rows.filter((x) => x.line_id != null && x.component === "CGST").reduce((a, x) => a + Number(x.taxable), 0);
    assert.equal(minor(base), minor(1000.0 - 31.1 + 50), "CGST rows alone carry each line's base once");
    assert.ok(r.taxTotal > 0);
    // a one-paisa slip anywhere is not hidden by a tolerance
    await db.query("update invoices set total_amount = total_amount + 0.01 where id = 'm1'");
    assert.ok((await documentIssues(asSql(db), "invoice", "m1")).some((i) => i.code === "TOTAL_MISMATCH" && /Saved total/.test(i.reason)));
  } finally {
    setActiveRegime("");
  }
});

async function savePurchase(db: PGlite, id: string, amount: number, o: { kind?: string; writeRows?: boolean } = {}) {
  const kind = o.kind ?? "STANDARD";
  const r = computeDocumentTax({ regime: "", docType: "purchase", role: "purchase", date: "2026-10-05", kind, discount: 0, lines: [{ amount, ratePct: 18 }], placeOfSupply: "27", originPlace: "29" });
  await db.query("insert into purchases (id, purchase_no, supplier_inv_no, purchase_date, supplier_id, subtotal, vat_amount, total_amount, vat_kind) values ($1,$2,$2,'2026-10-05','s1',$3,$4,$5,$6)", [id, `B-${id}`, amount, r.taxTotal, r.total, kind]);
  await db.query("insert into purchase_items (id, purchase_id, amount, vat_amount, tax_rate_value, sort_order) values ($1,$2,$3,$4,18,0)", [`${id}-l0`, id, amount, r.taxTotal]);
  if (o.writeRows !== false) await refreshDocumentTax(asSql(db), "purchase", id);
}

test("purchases: valid bill passes; missing rows block; reverse charge needs both its input and output rows", async () => {
  setActiveRegime("IN");
  try {
    const db = await books();
    await savePurchase(db, "b1", 100);
    assert.deepEqual(await documentIssues(asSql(db), "purchase", "b1"), []);
    await db.query("delete from document_tax where doc_id = 'b1'");
    assert.ok((await documentIssues(asSql(db), "purchase", "b1")).some((i) => i.code === "MISSING_TAX"));

    await savePurchase(db, "r1", 100, { kind: "REVERSE" });
    assert.deepEqual(await documentIssues(asSql(db), "purchase", "r1"), [], "reverse charge: input and output of the same components, supplier paid the net only");
    await db.query("delete from document_tax where doc_id = 'r1' and direction = 'OUTPUT'");
    const issues = await documentIssues(asSql(db), "purchase", "r1");
    assert.ok(issues.some((i) => i.code === "MISSING_TAX" || i.code === "TOTAL_MISMATCH"), JSON.stringify(issues));
    await assert.rejects(loadGstData(asSql(db), "2026-10-01", "2026-10-31"), GstBlockedError, "the ITC / 3B output is blocked");
  } finally {
    setActiveRegime("");
  }
});

test("credit and debit notes: stored with the components they were posted with; missing or inconsistent rows block the output", async () => {
  setActiveRegime("IN");
  try {
    const db = await books();
    const sql = asSql(db);
    await saveInvoice(db, "i1", [{ amount: 100, ratePct: 18 }], { place: "p27" });
    await db.query("insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount, place_of_supply_id) values ('cn1','CN-1','2026-10-08','c1','i1',59,9,'p27')");
    assert.ok((await documentIssues(sql, "credit_note", "cn1")).some((i) => i.code === "MISSING_TAX"), "a note with GST and no stored rows is never silently omitted");
    await assert.rejects(loadGstData(sql, "2026-10-01", "2026-10-31"), GstBlockedError);
    // as the save does: the posted split is stored in the same transaction
    await withTx(sql, async () => saveNoteTax(sql, "credit_note", "cn1", [{ component: "CGST", direction: "OUTPUT", amount: 4.5 }, { component: "SGST", direction: "OUTPUT", amount: 4.5 }], 50));
    assert.deepEqual(await documentIssues(sql, "credit_note", "cn1"), []);
    const data = await loadGstData(sql, "2026-10-01", "2026-10-31");
    const note = data.sales.find((s) => s.kind === "CRN");
    assert.ok(note);
    assert.equal(note.lines.reduce((a, l) => a + l.cgst, 0), 4.5);
    assert.equal(note.lines.reduce((a, l) => a + l.sgst, 0), 4.5);
    // the linked invoice changing later cannot change the stored note allocation
    await db.query("update document_tax set amount = amount * 2 where doc_id = 'i1'"); // the invoice is now damaged -> blocked on its own
    assert.ok((await documentIssues(sql, "invoice", "i1")).length > 0);
    assert.deepEqual(await documentIssues(sql, "credit_note", "cn1"), [], "the note keeps its own stored components");
    await db.query("update document_tax set amount = 5 where doc_id = 'cn1' and component = 'SGST'");
    assert.ok((await documentIssues(sql, "credit_note", "cn1")).some((i) => i.code === "TOTAL_MISMATCH"));
    await deleteNoteTax(sql, "credit_note", "cn1");
    assert.equal((await rowsOf(db, "credit_note", "cn1")).length, 0);

    await db.query("insert into purchases (id, purchase_no, supplier_inv_no, purchase_date, supplier_id, subtotal, vat_amount, total_amount) values ('b9','B-9','B-9','2026-10-05','s1',100,18,118)");
    await db.query("insert into debit_notes (id, debit_note_no, debit_date, supplier_id, purchase_id, amount, vat_amount) values ('dn1','DN-1','2026-10-09','s1','b9',59,9)");
    assert.ok((await documentIssues(sql, "debit_note", "dn1")).some((i) => i.code === "MISSING_TAX"));
    await saveNoteTax(sql, "debit_note", "dn1", [{ component: "IGST", direction: "INPUT", amount: 9 }], 50);
    assert.deepEqual(await documentIssues(sql, "debit_note", "dn1"), []);
  } finally {
    setActiveRegime("");
  }
});

test("a UAE company: nothing changes (no required rows, no note rows, informational policy kept)", async () => {
  setActiveRegime("AE");
  try {
    const db = await books();
    const sql = asSql(db);
    await db.query("insert into invoices (id, invoice_no, invoice_date, subtotal, vat_amount, total_amount) values ('a1','A-1','2026-10-05',100,5,105)");
    await db.query("insert into invoice_items (id, invoice_id, amount, vat_amount, tax_rate_value) values ('a1-l0','a1',100,5,5)");
    await refreshDocumentTax(sql, "invoice", "a1");
    assert.ok((await rowsOf(db, "invoice", "a1")).length > 0);
    await saveNoteTax(sql, "credit_note", "cn9", [{ component: "VAT", direction: "OUTPUT", amount: 1 }], 20);
    assert.equal((await rowsOf(db, "credit_note", "cn9")).length, 0, "no note rows in a UAE company");
    // a tax-row failure stays optional for the UAE: logged, the save goes on
    await failInserts(db, true);
    await refreshDocumentTax(sql, "invoice", "a1");
    assert.ok((await db.query("select 1 from developer_errors where source = 'tax-rows'")).rows.length >= 1);
  } finally {
    setActiveRegime("");
  }
});

test("India: a failed required tax write rolls the whole new save back, and a failed edit keeps the committed document and its rows", async () => {
  setActiveRegime("IN");
  try {
    const db = await books();
    const sql = asSql(db);
    // new save: document + lines + rows in one transaction; the row write fails -> nothing remains, the error is visible
    await failInserts(db, true);
    await assert.rejects(
      withTx(sql, async () => {
        await saveInvoice(db, "f1", [{ amount: 100, ratePct: 18 }], { place: "p27" });
        return "saved";
      }),
      /GST tax details could not be saved|Nothing was saved/,
    );
    assert.equal((await db.query<{ n: number }>("select count(*)::int as n from invoices where id = 'f1'")).rows[0].n, 0);
    assert.equal((await db.query<{ n: number }>("select count(*)::int as n from invoice_items where invoice_id = 'f1'")).rows[0].n, 0);
    await failInserts(db, false);

    // edit: the original is committed, then an edit whose row write fails
    await saveInvoice(db, "e1", [{ amount: 100, ratePct: 18 }], { place: "p27" });
    const before = await rowsOf(db, "invoice", "e1");
    await failInserts(db, true);
    await assert.rejects(
      withTx(sql, async () => {
        await db.query("update invoices set vat_amount = 36, total_amount = 236, subtotal = 200 where id = 'e1'");
        await db.query("update invoice_items set amount = 200, vat_amount = 36 where id = 'e1-l0'");
        await refreshDocumentTax(sql, "invoice", "e1");
      }),
      /Nothing was saved/,
    );
    await failInserts(db, false);
    assert.deepEqual(await rowsOf(db, "invoice", "e1"), before, "the committed rows are intact");
    assert.equal((await db.query<{ total_amount: number }>("select total_amount from invoices where id = 'e1'")).rows[0].total_amount, 118);
    assert.deepEqual(await documentIssues(sql, "invoice", "e1"), []);

    // a delete whose tax-row removal fails keeps the document
    await db.query("create or replace function block_dt() returns trigger as $$ begin raise exception 'blocked'; end $$ language plpgsql");
    await db.query("create trigger no_delete before delete on document_tax for each row execute function block_dt()");
    await assert.rejects(
      withTx(sql, async () => {
        await db.query("delete from invoice_items where invoice_id = 'e1'");
        await db.query("delete from invoices where id = 'e1'");
        await deleteDocumentTax(sql, "invoice", "e1");
      }),
      /Nothing was saved/,
    );
    assert.equal((await db.query<{ n: number }>("select count(*)::int as n from invoices where id = 'e1'")).rows[0].n, 1);
  } finally {
    setActiveRegime("");
  }
});

test("India: when the savepoint rollback itself fails the save fails visibly (no silent partial commit)", async () => {
  setActiveRegime("IN");
  try {
    const db = await books();
    const real = asSql(db);
    let fail = false;
    const flaky = {
      async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
        if (fail && /^rollback to savepoint/i.test(text.trim())) throw new Error("rollback refused");
        return real.query<T>(text, params);
      },
    } as unknown as Sql;
    await failInserts(db, true);
    await saveInvoice(db, "p1", [{ amount: 100, ratePct: 18 }], { place: "p27", writeRows: false });
    fail = true;
    await assert.rejects(withTx(flaky, async () => refreshDocumentTax(flaky, "invoice", "p1")), /could not be saved|Nothing was saved/);
  } finally {
    setActiveRegime("");
  }
});

test("proforma conversion, invoice save, purchase save and the delete paths all go through the required writer inside their transaction", () => {
  const sales = read("src/lib/server/sales.ts");
  const purchases = read("src/lib/server/purchases.ts");
  assert.equal((sales.match(/await refreshDocumentTax\(sql, "invoice", id\);/g) || []).length, 2, "save + proforma conversion");
  assert.ok(sales.includes('await deleteDocumentTax(sql, "invoice", data.id);'));
  assert.ok(purchases.includes('await refreshDocumentTax(sql, "purchase", id);') && purchases.includes('await deleteDocumentTax(sql, "purchase", data.id);'));
  assert.ok(sales.includes('await saveNoteTax(sql, "credit_note", id, notePlan?.legacy ? notePlan.components : notePlan?.rows, creditNet);') && sales.includes('await deleteNoteTax(sql, "credit_note", data.id);'));
  assert.ok(purchases.includes('await saveNoteTax(sql, "debit_note", id, notePlan?.legacy ? notePlan.components : notePlan?.rows, returnNet, "", !billBlocked);') && purchases.includes('await deleteNoteTax(sql, "debit_note", data.id);'));
  // the same list is posted and stored
  assert.ok(sales.includes("taxSplit: notePlan?.components,") && purchases.includes("taxSplit: billBlocked || billPct != null ? undefined : notePlan?.components,"));
  const doc = read("src/lib/tax/document-tax.ts");
  assert.ok(doc.includes("if (usesComponentTax()) await assertDocumentComplete(sql, docType, docId);"));
  assert.ok(doc.includes("if (usesComponentTax()) {\n    try {\n      await withTx(sql, work);"), "India: errors are thrown, not recorded");
});

test("output gates: returns, e-invoice and print are blocked; stale results cannot be downloaded; diagnostics stay labelled", () => {
  const server = read("src/lib/server/gst-returns.ts");
  assert.ok(server.includes("if (err instanceof GstBlockedError) return { blocked: true as const"));
  assert.ok(server.includes("documentIssues(sql, isInvoice ? \"invoice\" : \"credit_note\", asStr(head.id))"));
  assert.ok(server.includes("does not match the saved document total"));
  const data = read("src/lib/tax/gst-data.ts");
  assert.ok(data.indexOf("scopeIssues(sql, from, to)") < data.indexOf("buildGstr") || !data.includes("buildGstr"), "validation comes before any builder");
  assert.ok(data.includes("if (issues.length) throw new GstBlockedError(issues);"));
  assert.ok(!/catch\(\(\) =>/.test(data), "no SQL failure is turned into an empty list");
  const screen = read("src/routes/_authed/gst-returns.tsx");
  assert.ok(screen.includes("const changeRange") && screen.includes("setData(null);") && screen.includes("blocked.issues.map"));
  assert.ok(screen.indexOf("{data && g1 && g3 ? (") > screen.indexOf("{blocked ? ("), "downloads exist only inside the success branch");
  const sheet = read("src/components/print-sheet.tsx");
  assert.ok(sheet.includes("if (props.doc.integrityIssues?.length) return <GstBlockedSheet"));
  assert.ok(read("src/lib/server/sales.ts").includes("const gstIntegrity = (await documentIssues(sql, \"invoice\", id)).map(issueText);"));
});

test("backup / restore and clear: tax rows (invoice, purchase, note) travel with the books; an incomplete restored book stays blocked", async () => {
  assert.ok(BACKUP_TABLES.includes("document_tax"));
  setActiveRegime("IN");
  try {
    const a = await books();
    await saveInvoice(a, "i1", [{ amount: 100, ratePct: 18 }], { place: "p27" });
    await a.query("insert into credit_notes (id, credit_note_no, credit_date, customer_id, invoice_id, amount, vat_amount) values ('cn1','CN-1','2026-10-08','c1','i1',59,9)");
    await saveNoteTax(asSql(a), "credit_note", "cn1", [{ component: "CGST", direction: "OUTPUT", amount: 4.5 }, { component: "SGST", direction: "OUTPUT", amount: 4.5 }], 50);
    // "restore": copy every table into a second database (same schema), as a restore does
    const b = await books();
    for (const t of ["invoices", "invoice_items", "credit_notes", "document_tax"]) {
      const rows = (await a.query<Record<string, unknown>>(`select * from ${t}`)).rows;
      for (const r of rows) {
        const cols = Object.keys(r);
        await b.query(`insert into ${t} (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")})`, cols.map((c) => r[c]));
      }
    }
    assert.deepEqual((await scopeIssues(asSql(b), "2026-10-01", "2026-10-31")).issues, [], "complete data reconciles after restore");
    await b.query("delete from document_tax where doc_id = 'cn1'");
    await b.query("delete from document_tax where line_id = 'i1-l0' and component = 'SGST'");
    const issues = (await scopeIssues(asSql(b), "2026-10-01", "2026-10-31")).issues;
    assert.ok(issues.some((i) => i.docType === "credit_note") && issues.some((i) => i.docType === "invoice"), "incomplete restored data blocks the outputs");
  } finally {
    setActiveRegime("");
  }
});

test("company switch: the check reads only the open company's books (no cross-company tax context)", async () => {
  setActiveRegime("IN");
  try {
    const a = await books();
    const b = await books("29");
    await saveInvoice(a, "i1", [{ amount: 100, ratePct: 18 }], { place: "p27" });
    assert.equal((await scopeIssues(asSql(b), "2026-10-01", "2026-10-31")).checked, 0);
    assert.equal((await scopeIssues(asSql(a), "2026-10-01", "2026-10-31")).checked, 1);
  } finally {
    setActiveRegime("");
  }
});

test("pure validator: structured result, message names the document and the figures, minor-unit comparison", () => {
  const doc: CheckDoc = {
    docType: "invoice", id: "x", number: "INV-0012", kind: "STANDARD", subtotal: 100, discount: 0, vatAmount: 18, totalAmount: 118, roundOff: 0,
    lines: [{ id: "l1", amount: 100, vatAmount: 18, ratePct: 18 }],
    rows: [{ docType: "invoice", docId: "x", lineId: "l1", component: "CGST", direction: "OUTPUT", rate: 9, taxable: 100, amount: 9 }, { docType: "invoice", docId: "x", lineId: null, component: "CGST", direction: "OUTPUT", rate: 9, taxable: 100, amount: 9 }] as TaxRowIn[],
  };
  const issues = validateDocumentTax(doc);
  assert.ok(issues.length > 0);
  for (const i of issues) assert.ok(i.docType && i.id && i.number === "INV-0012" && i.code && i.reason);
  const msg = blockedMessage(issues);
  assert.match(msg, /^GST output blocked: 1 document has incomplete or inconsistent tax details\. No export file was created\. Invoice INV-0012:/);
  assert.equal(minor(0.1 + 0.2), 30);
  assert.equal(minor(18.0049), 1800);
  assert.equal(minor(1.005), 101, "half up, not lost to binary floating point");
});
