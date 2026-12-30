import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { buildPintAe, dueDateFor, emirateCode, emirateInAddress, paymentMeansCode, pintProblems, uaeTime, uuidV5, type PintDoc, type PintLine } from "./tax/packs/ae/pint-ae.ts";
import { creditReasonCode, loadPintAe } from "./tax/packs/ae/pint-ae-sql.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

const seller = { name: "Al Noor Trading LLC", tradeName: "Al Noor", trn: "100234567890003", address: "Office 12, Al Nahda Street", city: "Sharjah", emirate: "SHJ", legalId: "1234567", legalIdType: "TL", legalIdIssuer: "Sharjah Economic Development Department" };
const buyer = { name: "Noor Electronics", trn: "134567890123003", address: "Street 4", city: "Abu Dhabi", emirate: "AUH" };
const line = (name: string, qty: number, price: number, discount = 0, rate = 5, cat: "S" | "Z" = "S"): PintLine => {
  const gross = Math.round(qty * price * 100) / 100;
  return { name, description: name, quantity: qty, unitCode: "C62", gross, discount, vat: cat === "Z" ? 0 : Math.round((gross - discount) * rate) / 100, ratePct: rate, category: cat, isService: false, hsCode: "85171200" };
};
const doc = (over: Partial<PintDoc> = {}): PintDoc => ({
  kind: "invoice", no: "INV-1", issueDate: "2026-11-01", issueTime: "09:30:00", dueDate: "2026-12-01", currency: "AED", paymentMeansCode: "30", payeeIban: "AE070331234567890123456",
  seller, buyer, lines: [line("Item A", 100, 10)], roundOff: 0, storedTotal: 1050, ...over,
});

test("uuid v5 equals the standard library, and is the same every time", () => {
  const ns = Buffer.from("6ba7b8119dad11d180b400c04fd430c8", "hex");
  const h = createHash("sha1").update(Buffer.concat([ns, Buffer.from("sjmr:test")])).digest();
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const x = h.subarray(0, 16).toString("hex");
  assert.equal(uuidV5("sjmr:test"), `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`);
  assert.equal(buildPintAe(doc()).uuid, buildPintAe(doc()).uuid);
  assert.notEqual(buildPintAe(doc()).uuid, buildPintAe(doc({ no: "INV-2" })).uuid);
});

test("small helpers: emirate, payment code, due date, UAE time, credit reason", () => {
  assert.equal(emirateCode("Abu Dhabi"), "AUH");
  assert.equal(emirateCode("dubai"), "DXB");
  assert.equal(emirateCode("nowhere"), "");
  assert.equal(emirateInAddress("Shop 4, Ajman, UAE"), "AJM");
  assert.equal(emirateInAddress("Dubai and Sharjah"), "", "two emirates named = no guess");
  assert.equal(paymentMeansCode("CASH"), "10");
  assert.equal(paymentMeansCode("CHEQUE"), "20");
  assert.equal(paymentMeansCode("CARD"), "1");
  assert.equal(paymentMeansCode("CREDIT"), "1"); // Fix 266: 30 needs the seller IBAN (IBR-192-AE)
  assert.equal(paymentMeansCode("CREDIT", true), "30");
  assert.equal(paymentMeansCode(undefined), "1");
  assert.equal(dueDateFor("2026-11-01", ""), "2026-11-01");
  assert.equal(dueDateFor("2026-11-01", "Net 30 days"), "2026-12-01");
  assert.equal(uaeTime("2026-11-01T22:30:00Z"), "02:30:00", "UTC+4");
  assert.equal(creditReasonCode("Goods returned"), "DL8.61.1.D");
  assert.equal(creditReasonCode("cancelled order"), "DL8.61.1.A");
  assert.equal(creditReasonCode("volume discount"), "VD");
  assert.equal(creditReasonCode(""), "DL8.61.1.C");
});

test("a good invoice builds a file with the PINT AE identifiers", () => {
  const r = buildPintAe(doc());
  assert.deepEqual(r.problems, []);
  assert.equal(r.fileName, "INV-1-e-invoice.xml");
  assert.match(r.xml, /urn:peppol:pint:billing-1@ae-1/);
  assert.match(r.xml, /<cbc:ProfileID>urn:peppol:bis:billing<\/cbc:ProfileID>/);
  assert.match(r.xml, /schemeID="0235">1002345678</, "seller TIN");
  assert.match(r.xml, /<cbc:InvoiceTypeCode[^>]*>380</);
  assert.match(r.xml, /<cbc:CompanyID>100234567890003<\/cbc:CompanyID>/);
  assert.match(r.xml, /schemeAgencyName="Sharjah Economic Development Department"/);
  assert.deepEqual(r.totals, { net: 1000, tax: 50, payable: 1050 });
});

test("a credit note is type 381, names the invoice and the reason", () => {
  const r = buildPintAe(doc({ kind: "credit-note", no: "CN-1", billingRef: { no: "INV-1", date: "2026-11-01" }, creditReasonCode: "DL8.61.1.D" }));
  assert.deepEqual(r.problems, []);
  assert.equal(r.fileName, "CN-1-e-credit-note.xml");
  assert.match(r.xml, /<CreditNote/);
  assert.match(r.xml, /DL8\.61\.1\.D/);
  assert.match(r.xml, /<cbc:ID>INV-1<\/cbc:ID>/);
  const bad = pintProblems(doc({ kind: "credit-note", no: "CN-2" }));
  assert.ok(bad.some((p) => /invoice/i.test(p)), "a credit note without an invoice is refused");
});

test("problems are named and no file is made", () => {
  const cases: Array<[Partial<PintDoc>, RegExp]> = [
    [{ seller: { ...seller, trn: "12" } }, /TRN/],
    [{ seller: { ...seller, legalId: "" } }, /licen[cs]e|registration/i],
    [{ seller: { ...seller, emirate: "" } }, /emirate/i],
    [{ buyer: { ...buyer, trn: "" } }, /TRN/],
    [{ buyer: { ...buyer, address: "" } }, /address/i],
    [{ lines: [{ ...line("Goods", 1, 10), hsCode: "" }], storedTotal: 10.5 }, /HS code/i],
    [{ storedTotal: 999 }, /total/i],
    [{ lines: [] }, /line/i],
  ];
  for (const [over, re] of cases) {
    const r = buildPintAe(doc(over));
    assert.ok(r.problems.some((p) => re.test(p)), `expected ${re} in ${JSON.stringify(r.problems)}`);
    assert.equal(r.xml, "", "no file while there are problems");
  }
});

test("discount, zero rate, mixed rates and round-off keep the arithmetic exact", () => {
  const d = doc({
    lines: [line("Taxed", 10, 12.34), line("Zero", 5, 10, 0, 0, "Z"), line("Disc", 3, 3.33, 0.5)],
    roundOff: 0,
    storedTotal: 0,
  });
  const total = d.lines.reduce((s, l) => s + l.gross - l.discount + l.vat, 0);
  d.storedTotal = Math.round(total * 100) / 100;
  const r = buildPintAe(d);
  assert.deepEqual(r.problems, []);
  assert.match(r.xml, /<cbc:ID>Z<\/cbc:ID>/);
  assert.match(r.xml, /<cbc:ID>S<\/cbc:ID>/);
  assert.match(r.xml, /AllowanceCharge/);
  const e = buildPintAe(doc({ lines: [line("Odd", 1, 10.07)], roundOff: -0.03, storedTotal: 10.54 }));
  assert.deepEqual(e.problems, []);
  assert.match(e.xml, /PayableRoundingAmount/);
});

// ---------------------------------------------------------------- a real database

async function books() {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
  const sql = { query: async <T>(text: string, params: unknown[] = []) => JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows)) as T[] } as unknown as Sql;
  return { db, sql };
}

test("the loader reads saved books and builds the invoice and the credit note", async () => {
  const { db, sql } = await books();
  try {
    await db.exec(`insert into settings(id, company_name, vat_trn, address) values ('company', 'Al Noor Trading LLC', '100234567890003', 'Office 12, Al Nahda Street, Sharjah')
      on conflict (id) do update set company_name = excluded.company_name, vat_trn = excluded.vat_trn, address = excluded.address`);
    await db.exec(`update settings set trade_license_no = '1234567', trade_license_type = 'TL', trade_license_authority = 'Sharjah Economic Development Department' where id = 'company'`);
    await db.exec(`insert into customers(id,customer_code,name,trn,address) values ('c1','C1','Noor Electronics','134567890123003','Street 4, Abu Dhabi');
      insert into items(id,code,name,unit,is_service,hsn_code) values ('it1','I1','Phone','NOS',false,'85171200');
      insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,discount,vat_amount,total_amount,balance,status,vat_kind,payment_method)
        values ('i1','A-1','2026-10-01','c1',1000,0,50,1050,1050,'ISSUED','STANDARD','CREDIT'),
               ('i2','A-2','2026-10-02','c1',100,0,0,100,100,'DRAFT','STANDARD','CREDIT'),
               ('i3','A-3','2026-10-03','c1',100,0,0,100,100,'ISSUED','EXEMPT','CREDIT');
      insert into invoice_items(id,invoice_id,item_id,description,quantity,unit_price,amount,vat_amount,unit_label,sort_order)
        values ('l1','i1','it1','Phone',100,10,1000,50,'',1),('l2','i2','it1','Phone',1,100,100,0,'',1),('l3','i3','it1','Phone',1,100,100,0,'',1);
      insert into credit_notes(id,credit_note_no,credit_date,customer_id,invoice_id,amount,vat_amount,reason)
        values ('n1','CN-1','2026-10-05','c1','i1',105,5,'Goods returned');
      insert into credit_note_items(id,credit_note_id,item_id,description,quantity,unit_price,amount,vat_amount,sort_order)
        values ('m1','n1','it1','Phone',10,10,100,5,1);`);

    const inv = await loadPintAe(sql, "invoice", "i1");
    assert.deepEqual(inv.problems, [], JSON.stringify(inv.problems));
    assert.match(inv.xml, /<cbc:ID>A-1<\/cbc:ID>/);
    assert.deepEqual(inv.totals, { net: 1000, tax: 50, payable: 1050 });

    const again = await loadPintAe(sql, "invoice", "i1");
    assert.equal(again.uuid, inv.uuid, "same invoice, same UUID");

    const note = await loadPintAe(sql, "credit-note", "n1");
    assert.deepEqual(note.problems, [], JSON.stringify(note.problems));
    assert.match(note.xml, /<CreditNote/);
    assert.match(note.xml, /DL8\.61\.1\.D/);

    const draft = await loadPintAe(sql, "invoice", "i2");
    assert.equal(draft.xml, "");
    assert.ok(draft.problems.some((p) => /draft/i.test(p)));
    const exempt = await loadPintAe(sql, "invoice", "i3");
    assert.equal(exempt.xml, "");
    assert.ok(exempt.problems.some((p) => /exempt/i.test(p)));
    const none = await loadPintAe(sql, "invoice", "nope");
    assert.equal(none.found, false);

    // the buyer's missing TRN stops the file and says so
    await db.exec(`update customers set trn = '' where id = 'c1'`);
    const noTrn = await loadPintAe(sql, "invoice", "i1");
    assert.equal(noTrn.xml, "");
    assert.ok(noTrn.problems.some((p) => /TRN/.test(p)));
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------- the on / off switch

test("the switch: default off, saved, and every entry point follows it", async () => {
  const mig = read("migrations/0096_einvoice_switch.sql");
  assert.match(mig, /einvoice_enabled boolean not null default false/);
  assert.match(read("src/lib/books-repair.ts"), /einvoice_enabled/);

  const { db, sql } = await books();
  try {
    await db.exec(`insert into settings(id, company_name) values ('company','X') on conflict (id) do nothing`);
    const row = (await sql.query<{ einvoice_enabled: boolean }>("select einvoice_enabled from settings where id = 'company'"))[0];
    assert.equal(row.einvoice_enabled, false, "a new company starts with e-invoicing off");
  } finally {
    await db.close();
  }

  const server = read("src/lib/server/ae-einvoice.ts");
  assert.match(server, /requireEinvoiceOn/);
  assert.match(server, /name: "ae-einvoice\.einvoiceFile"/);
  assert.match(server, /name: "ae-einvoice\.einvoiceReadiness"/);
  assert.equal((server.match(/await requireEinvoiceOn\(/g) || []).length >= 2, true, "both actions check the switch");
  assert.match(read("desktop/server-fns-manifest.mjs"), /"ae-einvoice\.einvoiceFile"/);
  assert.match(read("src/components/app-shell.tsx"), /settings\?\.einvoice_enabled !== true/);
  assert.match(read("src/routes/_authed/e-invoicing.tsx"), /einvoice_enabled === true/);
  assert.match(read("src/components/einvoice-button.tsx"), /useEInvoiceOn/);
  assert.match(read("src/components/invoice-form.tsx"), /eInvoiceOn/);
  assert.match(read("src/routes/_authed/credit-notes/$id.tsx"), /EInvoicePanel kind="credit-note"/);
  assert.match(read("src/routes/_authed/settings.tsx"), /einvoice_enabled/);
  assert.match(read("src/lib/server/masters.ts"), /einvoice_enabled/);
});
