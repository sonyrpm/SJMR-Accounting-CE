import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { insertRetryingDocNo, planDocumentNumber } from "./server/helpers.ts";

function asSql(pg: PGlite): Sql {
  const run = async <T>(text: string, params: unknown[] = []) => {
    const res = await pg.query<T>(text, params);
    return res.rows;
  };
  const sql = (async <T>(strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = strings[0] ?? "";
    for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1] ?? ""}`;
    return run<T>(text, values);
  }) as Sql;
  sql.query = run;
  return sql;
}

async function books() {
  const pg = new PGlite();
  await pg.waitReady;
  await pg.exec(`
    create table settings (
      id text primary key,
      next_invoice_no integer not null,
      invoice_prefix text not null,
      next_receipt_no integer not null,
      receipt_prefix text not null,
      doc_number_widths text
    );
    insert into settings (id, next_invoice_no, invoice_prefix, next_receipt_no, receipt_prefix)
    values ('company', 86, '2026/', 4, 'RV-');
    create table invoices (
      id text primary key,
      invoice_no text not null unique,
      status text not null default 'POSTED',
      created_at timestamptz not null default now()
    );
    create table receipts (
      id text primary key,
      receipt_no text not null unique,
      created_at timestamptz not null default now()
    );
    insert into invoices (id, invoice_no, status) values
      ('a', '2026/83', 'POSTED'),
      ('b', '2026/84', 'POSTED'),
      ('c', '2026/85', 'POSTED');
  `);
  return { pg, sql: asSql(pg) };
}

test("deleted invoice tails are reused and a void row stays reserved", async () => {
  const { sql } = await books();
  await sql.query("delete from invoices where invoice_no in ('2026/84', '2026/85')");
  const planned = await planDocumentNumber(sql, "invoice");
  assert.equal(planned.no, "2026/84");
  const saved = await insertRetryingDocNo(sql, {
    nextField: "next_invoice_no",
    prefixField: "invoice_prefix",
    defaultPrefix: "",
    label: "Invoice",
  }, async (no) => {
    await sql.query("insert into invoices (id, invoice_no) values ($1, $2)", [`saved-${no}`, no]);
    return no;
  });
  assert.equal(saved.no, "2026/84");
  await sql.query("insert into invoices (id, invoice_no, status) values ('void', '2026/85', 'VOID')");
  const afterVoid = await planDocumentNumber(sql, "invoice");
  assert.equal(afterVoid.no, "2026/86");
});

test("a failed save consumes nothing and the next save rechecks", async () => {
  const { sql } = await books();
  await sql.query("delete from invoices where invoice_no in ('2026/84', '2026/85')");
  await assert.rejects(insertRetryingDocNo(sql, {
    nextField: "next_invoice_no",
    prefixField: "invoice_prefix",
    defaultPrefix: "",
    label: "Invoice",
  }, async () => {
    throw new Error("validation failed");
  }), /validation failed/);
  const rows = await sql.query<{ invoice_no: string }>("select invoice_no from invoices order by invoice_no");
  assert.deepEqual(rows.map((row) => row.invoice_no), ["2026/83"]);
  const preview = await planDocumentNumber(sql, "invoice");
  assert.equal(preview.no, "2026/84");
  const first = await insertRetryingDocNo(sql, {
    nextField: "next_invoice_no",
    prefixField: "invoice_prefix",
    defaultPrefix: "",
    label: "Invoice",
  }, async (no) => {
    await sql.query("insert into invoices (id, invoice_no) values ($1, $2)", ["one", no]);
    return no;
  });
  const second = await insertRetryingDocNo(sql, {
    nextField: "next_invoice_no",
    prefixField: "invoice_prefix",
    defaultPrefix: "",
    label: "Invoice",
  }, async (no) => {
    await sql.query("insert into invoices (id, invoice_no) values ($1, $2)", ["two", no]);
    return no;
  });
  assert.equal(first.no, "2026/84");
  assert.equal(second.no, "2026/85");
});

test("an empty prefix uses the counter and another series stays independent", async () => {
  const { sql } = await books();
  await sql.query("update settings set invoice_prefix = '2027/', next_invoice_no = 12 where id = 'company'");
  const year = await planDocumentNumber(sql, "invoice");
  assert.equal(year.no, "2027/0012");
  const receipt = await planDocumentNumber(sql, "receipt");
  assert.equal(receipt.no, "RV-00004");
});

test("a unique clash inside one save takes the next number and rolls back the failed insert", async () => {
  const { sql } = await books();
  await sql.query("delete from invoices where invoice_no in ('2026/84', '2026/85')");
  let attempt = 0;
  const saved = await insertRetryingDocNo(sql, {
    nextField: "next_invoice_no",
    prefixField: "invoice_prefix",
    defaultPrefix: "",
    label: "Invoice",
  }, async (no) => {
    attempt += 1;
    if (attempt === 1) {
      await sql.query("insert into invoices (id, invoice_no) values ('other', $1)", [no]);
      const err = new Error("duplicate key value violates unique constraint");
      (err as { code?: string }).code = "23505";
      throw err;
    }
    await sql.query("insert into invoices (id, invoice_no) values ('mine', $1)", [no]);
    return no;
  });
  assert.equal(attempt, 2);
  assert.equal(saved.no, "2026/85");
  const rows = await sql.query<{ id: string; invoice_no: string }>("select id, invoice_no from invoices order by invoice_no");
  assert.deepEqual(rows.map((row) => row.invoice_no), ["2026/83", "2026/85"]);
  const next = await planDocumentNumber(sql, "invoice");
  assert.equal(next.no, "2026/86");
});
