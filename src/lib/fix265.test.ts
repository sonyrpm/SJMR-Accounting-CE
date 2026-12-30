import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { einvoiceTable, einvoiceWord, isMarkedSent, sentLockMessage, unlockReason } from "./einvoice-lock.ts";
import { assertEInvoiceNotSent, clearSentRow, markSentRow, readSentState } from "./server/einvoice-lock.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

// ---------------------------------------------------------------- the pure rules

test("tables, words, the sent test and the unlock reason", () => {
  assert.equal(einvoiceTable("invoice"), "invoices");
  assert.equal(einvoiceTable("credit-note"), "credit_notes");
  assert.throws(() => einvoiceTable("receipt" as never));
  assert.equal(einvoiceWord("credit-note"), "credit note");
  assert.equal(isMarkedSent(null), false);
  assert.equal(isMarkedSent(""), false);
  assert.equal(isMarkedSent("2026-11-10T08:00:00Z"), true);
  assert.equal(isMarkedSent(new Date()), true);
  assert.throws(() => unlockReason("no"), /at least 5/);
  assert.equal(unlockReason("  marked by mistake  "), "marked by mistake");
});

test("the refusal names the document, the day, and the way out", () => {
  const inv = sentLockMessage("invoice", "2026/103", "2026-11-10T08:00:00Z");
  assert.match(inv, /invoice 2026\/103/);
  assert.match(inv, /2026-11-10/);
  assert.match(inv, /credit note to correct it/);
  assert.match(inv, /Hi-Sec PIN/);
  assert.match(sentLockMessage("credit-note", "CN-1", new Date("2026-11-10T08:00:00Z")), /credit note CN-1.*cannot be changed/);
});

// ---------------------------------------------------------------- a real database

async function books() {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
  const sql = { query: async <T>(text: string, params: unknown[] = []) => JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows)) as T[] } as unknown as Sql;
  await db.exec(`insert into settings(id, company_name) values ('company', 'Al Noor') on conflict (id) do nothing;
    insert into customers(id,customer_code,name) values ('c1','C1','Noor');
    insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,discount,vat_amount,total_amount,balance,status,vat_kind,payment_method)
      values ('i1','A-1','2026-10-01','c1',100,0,5,105,105,'ISSUED','STANDARD','CREDIT');
    insert into credit_notes(id,credit_note_no,credit_date,customer_id,invoice_id,amount,vat_amount,reason) values ('n1','CN-1','2026-10-05','c1','i1',10,0.5,'returned');`);
  return { db, sql };
}

test("marking a document sent locks it only while e-invoicing is on", async () => {
  const { db, sql } = await books();
  try {
    // not marked: nothing refuses
    await db.exec("update settings set einvoice_enabled = true where id = 'company'");
    await assertEInvoiceNotSent(sql, "invoice", "i1");
    assert.equal(await readSentState(sql, "invoice", "i1"), null);

    assert.equal(await markSentRow(sql, "invoice", "i1", "Owner", "uuid-1"), true);
    assert.equal(await markSentRow(sql, "invoice", "i1", "Other", "uuid-2"), false, "a second mark changes nothing");
    const st = await readSentState(sql, "invoice", "i1");
    assert.equal(st?.sentBy, "Owner");
    assert.equal(st?.uuid, "uuid-1");
    await assert.rejects(() => assertEInvoiceNotSent(sql, "invoice", "i1"), /marked as sent.*cannot be edited or deleted/);
    // the credit note is separate
    await assertEInvoiceNotSent(sql, "credit-note", "n1");
    assert.equal(await markSentRow(sql, "credit-note", "n1", "Owner", "uuid-3"), true);
    await assert.rejects(() => assertEInvoiceNotSent(sql, "credit-note", "n1"), /credit note CN-1/);

    // Owner: the lock works only with e-invoicing enabled
    await db.exec("update settings set einvoice_enabled = false where id = 'company'");
    await assertEInvoiceNotSent(sql, "invoice", "i1");
    await assertEInvoiceNotSent(sql, "credit-note", "n1");
    await db.exec("update settings set einvoice_enabled = true where id = 'company'");
    await assert.rejects(() => assertEInvoiceNotSent(sql, "invoice", "i1"), /marked as sent/);

    // unlock clears it, once
    const cleared = await clearSentRow(sql, "invoice", "i1");
    assert.equal(cleared?.uuid, "uuid-1");
    assert.equal(await clearSentRow(sql, "invoice", "i1"), null);
    await assertEInvoiceNotSent(sql, "invoice", "i1");
    // an unknown id and an empty id never refuse
    await assertEInvoiceNotSent(sql, "invoice", "nope");
    await assertEInvoiceNotSent(sql, "invoice", "");
  } finally {
    await db.close();
  }
});

// ---------------------------------------------------------------- wiring (fails on the old code)

test("the four edit and delete paths call the lock, inside their transaction", () => {
  const sales = read("src/lib/server/sales.ts");
  assert.match(sales, /import \{ assertEInvoiceNotSent, assertItemLines, einvoiceSwitchOn \} from "@\/lib\/server\/einvoice-lock"/);
  assert.match(sales, /assertEInvoiceNotSent\(sql, "invoice", editId\)/);
  assert.match(sales, /assertEInvoiceNotSent\(sql, "invoice", data\.id\)/);
  assert.match(sales, /assertEInvoiceNotSent\(sql, "credit-note", editId\)/);
  assert.match(sales, /assertEInvoiceNotSent\(sql, "credit-note", data\.id\)/);
  // the save checks sit after withTx( opens, the same place as the filed-period guard
  const saveInv = sales.slice(sales.indexOf('name: "sales.saveInvoice"'), sales.indexOf('name: "sales.deleteInvoice"'));
  assert.ok(saveInv.indexOf("withTx(sql, async () => {") < saveInv.indexOf('assertEInvoiceNotSent(sql, "invoice", editId)'));
});

test("the new actions are named, listed for the main PC, guarded and audited", () => {
  const server = read("src/lib/server/ae-einvoice.ts");
  for (const n of ["einvoiceSentState", "markEInvoiceSent", "unlockEInvoice"]) assert.match(server, new RegExp(`name: "ae-einvoice\\.${n}"`));
  const manifest = read("desktop/server-fns-manifest.mjs");
  assert.match(manifest, /"ae-einvoice\.einvoiceSentState"/);
  assert.match(manifest, /"ae-einvoice\.markEInvoiceSent"/);
  assert.match(manifest, /"ae-einvoice\.unlockEInvoice"/);
  assert.match(server, /requireEinvoiceOn\(sql\)[\s\S]*markSentRow/);
  assert.match(server, /requireHiSec\(sql, context\.userId, String\(data\.hiSecPin/);
  assert.match(server, /EINVOICE_MARKED_SENT/);
  assert.match(server, /EINVOICE_UNLOCKED/);
  // only a document whose file can be built is marked
  assert.match(server, /loadPintAe\(sql, kind, id\)[\s\S]*built\.problems\.length/);
});

test("screens show the sent box and old books get the columns", () => {
  assert.match(read("src/components/einvoice-button.tsx"), /Mark as sent to provider/);
  assert.match(read("src/components/einvoice-button.tsx"), /Unlock with Hi-Sec PIN/);
  assert.match(read("src/components/invoice-form.tsx"), /<EInvoicePanel kind="invoice"/);
  const repair = read("src/lib/books-repair.ts");
  for (const t of ["invoices", "credit_notes"]) for (const c of ["einvoice_sent_at", "einvoice_sent_by", "einvoice_uuid"]) assert.match(repair, new RegExp(`alter table ${t} add column if not exists ${c}`));
  assert.match(read("migrations/0097_einvoice_sent.sql"), /einvoice_sent_at timestamptz/);
});
