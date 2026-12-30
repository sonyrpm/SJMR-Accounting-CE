import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { filedPeriodMessage, filedPeriodOf, filedPeriodWarning, findFiledPeriod } from "./filed-period.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("B1: a date inside a filed (non-voided) return period is found; a voided return, another period and a bad date are not", async () => {
  const db = new PGlite();
  try {
    for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
    const { ensureFeatureTables } = await import(String("../../desktop/feature-schema.mjs"));
    const sql = { query: async <T>(text: string, params: unknown[] = []) => JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows)) as T[] } as unknown as Sql;
    await ensureFeatureTables(sql);
    await db.exec(`
      insert into tax_return_settlements(id,regime,from_date,to_date,posting_date,reference,output_amount,input_amount,net_amount,output_code,input_code,authority_code,snapshot,created_by)
        values ('s1','AE','2026-07-01','2026-09-30','2026-10-15','VAT-Q3',100,40,60,'6014','2010','6015','{}','t');
      insert into tax_return_settlements(id,regime,from_date,to_date,posting_date,reference,output_amount,input_amount,net_amount,output_code,input_code,authority_code,snapshot,created_by,voided_at)
        values ('s2','AE','2026-04-01','2026-06-30','2026-07-15','VAT-Q2',0,0,0,'6014','2010','6015','{}','t', now());`);
    assert.deepEqual(await filedPeriodOf(sql, "2026-08-15"), { from: "2026-07-01", to: "2026-09-30", reference: "VAT-Q3" });
    assert.deepEqual(await filedPeriodOf(sql, "2026-09-30"), { from: "2026-07-01", to: "2026-09-30", reference: "VAT-Q3" });
    assert.equal(await filedPeriodOf(sql, "2026-10-01"), null, "after the period");
    assert.equal(await filedPeriodOf(sql, "2026-05-10"), null, "a voided return does not lock");
    assert.equal(await filedPeriodOf(sql, ""), null);
    // an existing document that already sits in the filed period needs the warning even when its date is left unchanged or moved out
    await db.exec(`insert into customers(id,customer_code,name) values('c1','C1','C');
      insert into invoices(id,invoice_no,invoice_date,customer_id,subtotal,vat_amount,total_amount,balance,status) values('i1','I-1','2026-08-01','c1',1,0,1,1,'ISSUED');`);
    assert.ok(await findFiledPeriod(sql, ["2026-11-01"], { table: "invoices", column: "invoice_date", id: "i1" }), "moved out of the period");
    assert.equal(await findFiledPeriod(sql, ["2026-11-01"], { table: "invoices", column: "invoice_date", id: "nope" }), null);
    assert.ok(await findFiledPeriod(sql, ["2026-08-02"]));
    const msg = filedPeriodMessage({ from: "2026-07-01", to: "2026-09-30", reference: "VAT-Q3" }, "invoice");
    assert.match(msg, /Hi-Sec PIN/);
    assert.match(filedPeriodWarning(new Error(msg)) || "", /^The tax return for 2026-07-01 to 2026-09-30/);
    assert.equal(filedPeriodWarning(new Error("something else")), null);
  } finally {
    await db.close();
  }
});

test("B1: wiring (four saves guard the date, the audit says it, the window asks for the PIN and sends the save again)", () => {
  assert.match(read("src/lib/server/sales.ts"), /guardFiledPeriod\(sql, context\.userId, staff, \{ dates: \[invoiceDate\][\s\S]{0,200}what: "invoice"/);
  assert.match(read("src/lib/server/sales.ts"), /what: "credit note"/);
  assert.match(read("src/lib/server/purchases.ts"), /what: "purchase bill"/);
  assert.match(read("src/lib/server/purchases.ts"), /what: "debit note"/);
  assert.match(read("src/lib/server/filed-period.ts"), /action: "FILED_PERIOD_SAVE"/);
  const fn = read("src/lib/local-fn.ts");
  assert.match(fn, /filedPeriodWarning\(err\)/);
  assert.match(fn, /filedPeriodPin: pin/);
});
