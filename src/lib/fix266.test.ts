import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { ibanProblem, normalizeIban } from "./tax/packs/ae/einvoice-data.ts";
import { paymentMeansCode } from "./tax/packs/ae/pint-ae.ts";
import { loadPintAe } from "./tax/packs/ae/pint-ae-sql.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const IBAN = "AE070331234567890123456"; // the standard example UAE IBAN (valid check digits)

// Fix 266. PintLint (the newer official rules) rejected invoice 2026/100: rule IBR-192-AE says payment means code 30 (credit transfer)
// needs the seller's payment account (IBT-084). The file now says 30 only with a valid IBAN in Settings, else code 1.

test("an IBAN is checked the way banks do it", () => {
  assert.equal(normalizeIban(" ae07 0331-2345 6789 0123 456 "), IBAN);
  assert.equal(ibanProblem(IBAN), "");
  assert.equal(ibanProblem("AE07 0331 2345 6789 0123 456"), "");
  assert.match(ibanProblem("AE070331234567890123457"), /check digits/);
  assert.match(ibanProblem("AE12"), /23 characters/);
  assert.match(ibanProblem("GB82WEST12345698765432"), /23 characters/);
  assert.match(ibanProblem(""), /No IBAN/);
});

test("credit transfer (30) is chosen only when there is an IBAN", () => {
  assert.equal(paymentMeansCode("CREDIT"), "1");
  assert.equal(paymentMeansCode("BANK_TRANSFER"), "1");
  assert.equal(paymentMeansCode("CREDIT", true), "30");
  assert.equal(paymentMeansCode("BANK", true), "30");
  assert.equal(paymentMeansCode("CASH", true), "10");
  assert.equal(paymentMeansCode("CHEQUE", true), "20");
  assert.equal(paymentMeansCode("CARD", true), "1");
});

async function books() {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
  const sql = { query: async <T>(text: string, params: unknown[] = []) => JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows)) as T[] } as unknown as Sql;
  await db.exec(`insert into settings(id, company_name, vat_trn, address) values ('company', 'Al Noor Trading LLC', '100234567890003', 'Office 12, Al Nahda Street, Sharjah')
    on conflict (id) do update set company_name = excluded.company_name, vat_trn = excluded.vat_trn, address = excluded.address`);
  await db.exec(`update settings set trade_license_no = '1234567', trade_license_type = 'TL', trade_license_authority = 'Sharjah Economic Development Department' where id = 'company'`);
  await db.exec(`insert into customers(id,customer_code,name,trn,address,city) values ('c1','C1','Noor Electronics','134567890123003','Dubai','Dubai');
    insert into items(id,code,name,unit,is_service,hsn_code) values ('it1','I1','Phone','NOS',false,'85171200');
    insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,discount,vat_amount,total_amount,balance,status,vat_kind,payment_method)
      values ('i1','A-1','2026-10-01','c1',1000,0,50,1050,1050,'ISSUED','STANDARD','CREDIT'),
             ('i2','A-2','2026-10-02','c1',100,0,5,105,0,'ISSUED','STANDARD','CASH');
    insert into invoice_items(id,invoice_id,item_id,description,quantity,unit_price,amount,vat_amount,unit_label,sort_order)
      values ('l1','i1','it1','Phone',100,10,1000,50,'',1),('l2','i2','it1','Phone',1,100,100,5,'',1);`);
  return { db, sql };
}

test("the file carries the IBAN with code 30, or says code 1 without one", async () => {
  const { db, sql } = await books();
  try {
    const plain = await loadPintAe(sql, "invoice", "i1");
    assert.deepEqual(plain.problems, [], JSON.stringify(plain.problems));
    assert.match(plain.xml, /<cbc:PaymentMeansCode>1<\/cbc:PaymentMeansCode>/);
    assert.doesNotMatch(plain.xml, /PayeeFinancialAccount/);

    await db.exec(`update settings set einvoice_iban = '${IBAN}' where id = 'company'`);
    const withIban = await loadPintAe(sql, "invoice", "i1");
    assert.deepEqual(withIban.problems, [], JSON.stringify(withIban.problems));
    assert.match(withIban.xml, /<cbc:PaymentMeansCode>30<\/cbc:PaymentMeansCode>\s*<cac:PayeeFinancialAccount>\s*<cbc:ID>AE070331234567890123456<\/cbc:ID>\s*<\/cac:PayeeFinancialAccount>/);

    // a cash invoice never needs the account
    const cash = await loadPintAe(sql, "invoice", "i2");
    assert.match(cash.xml, /<cbc:PaymentMeansCode>10<\/cbc:PaymentMeansCode>/);
    assert.doesNotMatch(cash.xml, /PayeeFinancialAccount/);

    // a wrong IBAN in Settings stops the file and names the reason (it is not silently dropped)
    await db.exec(`update settings set einvoice_iban = 'AE070331234567890123457' where id = 'company'`);
    const bad = await loadPintAe(sql, "invoice", "i1");
    assert.equal(bad.xml, "");
    assert.ok(bad.problems.some((p) => /IBAN in Settings is not valid/.test(p)), JSON.stringify(bad.problems));
  } finally {
    await db.close();
  }
});

test("the buyer's emirate follows the city and address text, then the place of supply", async () => {
  const { db, sql } = await books();
  try {
    await db.exec(`insert into places_of_supply(id, code, name, is_active) values ('p-ajm', 'AJM', 'Ajman (AJM)', true) on conflict do nothing`);
    await db.exec(`update customers set place_of_supply_id = 'p-ajm' where id = 'c1'`);
    // city and address say Dubai, the customer's place of supply says Ajman (the case of invoice 2026/100): the postal address is Dubai
    const dubai = await loadPintAe(sql, "invoice", "i1");
    assert.match(dubai.xml, /<cbc:CityName>Dubai<\/cbc:CityName>\s*<cbc:CountrySubentity>DXB<\/cbc:CountrySubentity>/);
    // no emirate in the text: the place of supply decides
    await db.exec(`update customers set city = 'Industrial Area', address = 'Street 7' where id = 'c1'`);
    const place = await loadPintAe(sql, "invoice", "i1");
    assert.match(place.xml, /<cbc:CountrySubentity>AJM<\/cbc:CountrySubentity>/);
    // two emirates in the text: no guess, the place of supply decides
    await db.exec(`update customers set address = 'Road between Dubai and Ajman' where id = 'c1'`);
    const both = await loadPintAe(sql, "invoice", "i1");
    assert.match(both.xml, /<cbc:CountrySubentity>AJM<\/cbc:CountrySubentity>/);
  } finally {
    await db.close();
  }
});

test("Settings saves only a valid IBAN, shows the field, and old books get the column", () => {
  const masters = read("src/lib/server/masters.ts");
  assert.match(masters, /einvoice_iban[\s\S]{0,200}normalizeIban[\s\S]{0,200}ibanProblem/);
  assert.match(read("src/routes/_authed/settings.tsx"), /aria-label="Company IBAN"/);
  assert.match(read("src/lib/books-repair.ts"), /alter table settings add column if not exists einvoice_iban text/);
  assert.match(read("migrations/0098_einvoice_iban.sql"), /einvoice_iban text/);
  assert.match(read("src/lib/server/helpers.ts"), /einvoice_iban: row\.einvoice_iban/);
});
