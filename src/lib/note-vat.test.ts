import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { expectedNoteVat, lineBasedNoteVat, settleNoteVat, type NoteLinkedDoc } from "./note-vat.ts";
import { inclusiveVatPortion } from "./tax-options.ts";
import { resolveNoteVat, returnedLines } from "./server/note-vat.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

const std: NoteLinkedDoc = { vatKind: "STANDARD", vatRatePct: 5 };
const expectedFor = (amount: number, linked: NoteLinkedDoc | null, defaultPct: number | null = 5) =>
  expectedNoteVat({ amount, linked, defaultPct });

test("linked 5% document: the VAT inside the amount (the same 5/105 split the screens use)", () => {
  for (const amount of [105, 52.5, 1050, 0.21, 999.99, 238.1, 1]) {
    assert.equal(expectedFor(amount, std).vat, inclusiveVatPortion(amount, 5), String(amount));
  }
  assert.equal(expectedFor(105, std).vat, 5);
  assert.equal(expectedFor(110, { vatKind: "STANDARD", vatRatePct: 10 }).vat, 10);
});

test("an old document with no stored rate is 5%; zero, exempt and reverse charge give 0", () => {
  assert.equal(expectedFor(105, { vatKind: "STANDARD", vatRatePct: null }).vat, 5);
  for (const kind of ["ZERO", "EXEMPT", "REVERSE"]) assert.equal(expectedFor(105, { vatKind: kind, vatRatePct: 5 }).vat, 0, kind);
});

test("not linked: the default tax rate; an exempt default gives 0", () => {
  assert.equal(expectedFor(105, null, 5).vat, 5);
  assert.equal(expectedFor(115, null, 15).vat, 15);
  assert.equal(expectedFor(105, null, 0).vat, 0);
  assert.equal(expectedFor(105, null, null).vat, 5, "no default row: the usual rate of the regime");
});

test("the screen figure: equal or one fils off is replaced by the server figure; more is refused", () => {
  const e = expectedFor(105, std);
  assert.deepEqual(settleNoteVat({ amount: 105, browserVat: 5, expected: e, noun: "credit note" }), { vat: 5, corrected: false });
  assert.deepEqual(settleNoteVat({ amount: 105, browserVat: 5.01, expected: e, noun: "credit note" }), { vat: 5, corrected: true });
  assert.deepEqual(settleNoteVat({ amount: 105, browserVat: 4.99, expected: e, noun: "credit note" }), { vat: 5, corrected: true });
  assert.throws(() => settleNoteVat({ amount: 105, browserVat: 5.02, expected: e, noun: "credit note" }), /does not match the VAT worked out/);
  assert.throws(() => settleNoteVat({ amount: 105, browserVat: 105, expected: e, noun: "debit note" }), /debit note/);
  assert.throws(() => settleNoteVat({ amount: 105, browserVat: 0, expected: e, noun: "credit note" }), /Nothing was saved/, "VAT removed from a taxable note");
  assert.equal(settleNoteVat({ amount: 105, browserVat: undefined, expected: e, noun: "x" }).vat, 5, "no figure sent: the server figure");
  assert.equal(settleNoteVat({ amount: 105, browserVat: "", expected: e, noun: "x" }).vat, 5);
});

test("for 1,000 random amounts the server figure equals what the credit-note and debit-note screens send", () => {
  let s = 7;
  const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 1000; i += 1) {
    const amount = Math.round(next() * 500000) / 100;
    const pct = [5, 5, 5, 10, 15][Math.floor(next() * 5)];
    const screen = inclusiveVatPortion(amount, pct); // the screens' formula
    const out = settleNoteVat({ amount, browserVat: screen, expected: expectedFor(amount, { vatKind: "STANDARD", vatRatePct: pct }), noun: "credit note" });
    assert.equal(out.vat, screen);
    assert.equal(out.corrected, false);
  }
});

const sold: NoteLinkedDoc = {
  vatKind: "STANDARD", vatRatePct: 5,
  lines: [
    { itemId: "A", quantity: 10, amount: 100, vatAmount: 5 },
    { itemId: "B", quantity: 2, amount: 50, vatAmount: 2.5 },
    { itemId: "A", quantity: 4, amount: 80, vatAmount: 4 },
  ],
};

test("returned lines: stored line VAT pro rata to quantity", () => {
  // return 5 of the first 10 A: 50 + 2.5 = 52.50, VAT 2.50
  assert.deepEqual(lineBasedNoteVat(52.5, sold, [{ itemId: "A", quantity: 5 }]), { vat: 2.5, rows: 1 });
  // return 12 A: all 10 of line 1 (105) and 2 of line 3 (40 + 2 = 42)
  assert.deepEqual(lineBasedNoteVat(147, sold, [{ itemId: "A", quantity: 12 }]), { vat: 7, rows: 1 });
  const e = expectedNoteVat({ amount: 52.5, linked: sold, defaultPct: 5, returned: [{ itemId: "A", quantity: 5 }] });
  assert.equal(e.basis, "lines");
});

test("returned lines are not used when they do not fit: too many, unknown item, or an amount that is not those lines", () => {
  assert.equal(lineBasedNoteVat(52.5, sold, [{ itemId: "A", quantity: 99 }]), null);
  assert.equal(lineBasedNoteVat(52.5, sold, [{ itemId: "Z", quantity: 1 }]), null);
  assert.equal(lineBasedNoteVat(400, sold, [{ itemId: "A", quantity: 5 }]), null);
  assert.equal(expectedNoteVat({ amount: 400, linked: sold, defaultPct: 5, returned: [{ itemId: "A", quantity: 5 }] }).basis, "rate");
  assert.deepEqual(returnedLines([{ itemId: "A", quantity: 2 }, { itemId: "", quantity: 1 }, { itemId: "B", quantity: 0 }, null]), [{ itemId: "A", quantity: 2 }]);
});

// ---- the server step, on a real PGlite ----
function asSql(db: PGlite): Sql {
  return {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      return (await db.query<T>(text, params)).rows;
    },
  } as unknown as Sql;
}

async function books() {
  const db = new PGlite();
  const docs = ["invoices", "proformas", "quotations", "purchases"];
  for (const t of docs) await db.exec(`create table ${t} (id text primary key, vat_kind text default 'STANDARD', vat_rate_pct double precision, tax_rate_id text)`);
  for (const t of ["invoice_items", "proforma_items", "quotation_items", "purchase_items", "purchase_order_items"]) {
    const fk = t === "invoice_items" ? "invoice_id" : t === "purchase_items" ? "purchase_id" : "doc_id";
    await db.exec(`create table ${t} (id text primary key, ${fk} text, item_id text, quantity double precision, amount double precision, vat_amount double precision, sort_order integer default 0, tax_rate_id text, tax_rate_name text, tax_rate_value double precision)`);
  }
  await db.exec(`create table settings (id text primary key, place_of_supply boolean not null default false, vat_rate double precision)`);
  await db.exec(`create table credit_notes (id text primary key, amount double precision, vat_amount double precision, invoice_id text)`);
  await db.exec(`create table debit_notes (id text primary key, amount double precision, vat_amount double precision, purchase_id text)`);
  await db.exec(`insert into invoices (id, vat_kind, vat_rate_pct) values ('i5','STANDARD',5), ('i0','ZERO',0), ('old','STANDARD',null)`);
  await db.exec(`insert into purchases (id, vat_kind, vat_rate_pct) values ('p5','STANDARD',5)`);
  return db;
}

test("server: linked invoice, tampered or missing VAT, unlinked default rate, debit side", async () => {
  const db = await books();
  const sql = asSql(db);
  const credit = (over: Partial<Parameters<typeof resolveNoteVat>[1]>) =>
    resolveNoteVat(sql, { side: "sale", editId: "", linkedId: "i5", amount: 105, browserVat: 5, ...over });
  assert.equal(await credit({}), 5);
  assert.equal(await credit({ browserVat: 5.01 }), 5);
  await assert.rejects(credit({ browserVat: 105 }), /does not match the VAT worked out/);
  await assert.rejects(credit({ browserVat: 0 }), /does not match/);
  assert.equal(await credit({ browserVat: undefined }), 5);
  assert.equal(await credit({ linkedId: "i0", browserVat: 0 }), 0);
  await assert.rejects(credit({ linkedId: "i0", browserVat: 5 }), /does not match/);
  assert.equal(await credit({ linkedId: "old", browserVat: 5 }), 5, "an old document without a stored rate is 5%");
  // not linked: the default tax rate (seeded by the program)
  assert.equal(await credit({ linkedId: null, browserVat: 5 }), 5);
  // debit note against a purchase
  assert.equal(await resolveNoteVat(sql, { side: "purchase", editId: "", linkedId: "p5", amount: 210, browserVat: 10 }), 10);
  await assert.rejects(resolveNoteVat(sql, { side: "purchase", editId: "", linkedId: "p5", amount: 210, browserVat: 0 }), /debit note/);
});

test("server: saving an old note again with the same amount and link keeps its stored VAT", async () => {
  const db = await books();
  const sql = asSql(db);
  await db.exec(`insert into credit_notes (id, amount, vat_amount, invoice_id) values ('n1', 105, 4.76, 'i5')`);
  // reason edited only: the screen sends the stored 4.76, which is 0.24 off the rate figure; it is kept as it was saved
  assert.equal(await resolveNoteVat(sql, { side: "sale", editId: "n1", linkedId: "i5", amount: 105, browserVat: 4.76 }), 4.76);
  // the amount changes: the new figure is worked out again
  assert.equal(await resolveNoteVat(sql, { side: "sale", editId: "n1", linkedId: "i5", amount: 210, browserVat: 10 }), 10);
  await assert.rejects(resolveNoteVat(sql, { side: "sale", editId: "n1", linkedId: "i5", amount: 210, browserVat: 4.76 }), /does not match/);
});

test("server: returned lines sent with the note are used when they fit", async () => {
  const db = await books();
  const sql = asSql(db);
  await db.exec(`insert into invoice_items (id, invoice_id, item_id, quantity, amount, vat_amount, sort_order) values
    ('l1','i5','A',10,100,5,0), ('l2','i5','B',2,50,2.5,1)`);
  assert.equal(await resolveNoteVat(sql, { side: "sale", editId: "", linkedId: "i5", amount: 52.5, browserVat: 2.5, returned: [{ itemId: "A", quantity: 5 }] }), 2.5);
  await assert.rejects(resolveNoteVat(sql, { side: "sale", editId: "", linkedId: "i5", amount: 52.5, browserVat: 9, returned: [{ itemId: "A", quantity: 5 }] }), /does not match/);
});

test("saveCreditNote locks the invoice before resolving VAT, and both notes retain server VAT bounds", () => {
  const sales = read("src/lib/server/sales.ts");
  const credit = sales.slice(sales.indexOf("export const saveCreditNote"), sales.indexOf("export const deleteReceipt"));
  assert.match(credit, /await resolveNoteVat\(sql, \{\s*side: "sale", editId, linkedId: invoiceId, amount, browserVat: data\.vatAmount/);
  assert.ok(credit.indexOf("withTx(") < credit.indexOf("for update"), "the invoice is locked inside the transaction");
  assert.ok(credit.indexOf("for update") < credit.indexOf("resolveNoteVat("), "VAT uses the locked invoice and credited amounts");
  assert.match(credit, /boundedNoteVat\(amount, serverVat, linkedKind\)/);
  const purchases = read("src/lib/server/purchases.ts");
  const debit = purchases.slice(purchases.indexOf("export const saveDebitNote"), purchases.indexOf("export const deleteDebitNote"));
  assert.match(debit, /await resolveNoteVat\(sql, \{\s*side: "purchase", editId, linkedId: purchaseId, amount, browserVat: data\.vatAmount/);
  assert.ok(debit.indexOf("resolveNoteVat(") < debit.indexOf("withDocSave("));
  assert.match(debit, /boundedNoteVat\(amount, serverVat, linkedKind\)/);
});
