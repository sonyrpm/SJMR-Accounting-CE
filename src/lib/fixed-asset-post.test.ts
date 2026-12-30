import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { applyDirectDepreciationReclass, postFixedAssetDepreciation, previewDirectDepreciationReclass } from "./fixed-asset.ts";
import { FA_DEP_SOURCE } from "./fixed-asset-math.ts";
import type { Sql } from "./db.ts";

function asSql(db: PGlite) {
  return {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      const result = await db.query<T>(text, params);
      return result.rows;
    },
  };
}

async function books() {
  const db = new PGlite();
  await db.exec(`
    create table settings (id text primary key, next_voucher_no integer not null default 1);
    insert into settings (id, next_voucher_no) values ('company', 1);
    create table accounts (
      id text primary key,
      code text not null unique,
      name text not null,
      type text not null,
      is_active boolean not null default true,
      is_system boolean not null default false
    );
    create table vouchers (
      id text primary key,
      entry_no integer not null,
      voucher_date date not null,
      voucher_type text,
      ref_no text,
      narration text,
      source_type text,
      source_id text,
      created_by text
    );
    create table voucher_lines (
      id text primary key,
      voucher_id text not null,
      account_id text,
      account_code text not null,
      account_name text not null,
      debit double precision not null default 0,
      credit double precision not null default 0,
      narration text,
      -- Fix 280: the columns every real company has (migration 0008, books-repair); a journal is now one transaction,
      -- so the old-shape fallbacks of the line insert cannot run after a failed statement
      party_type text,
      party_id text,
      party_name text,
      cheque_no text,
      cheque_date date
    );
    insert into accounts (id, code, name, type) values
      ('a1', '4005', 'Vehicle', 'ASSET'),
      ('e1', '11013', 'Depreciation Expense', 'EXPENSE'),
      ('q1', '9004', 'Opening Balance Equity', 'EQUITY');
  `);
  const sql = asSql(db);
  await sql.query("alter table accounts add column if not exists account_kind text");
  await sql.query("update accounts set account_kind = 'fixed-asset' where id = 'a1'");
  await sql.query(
    `insert into vouchers (id, entry_no, voucher_date, voucher_type, narration, source_type, source_id)
     values ('open', 1, '2026-01-01', 'JOURNAL', 'opening', 'Fixed asset', 'opening:a1')`,
  );
  await sql.query(
    `insert into voucher_lines (id, voucher_id, account_id, account_code, account_name, debit, credit) values
      ('l1', 'open', 'a1', '4005', 'Vehicle', 10000, 0),
      ('l2', 'open', 'q1', '9004', 'Opening Balance Equity', 0, 10000)`,
  );
  await sql.query("update settings set next_voucher_no = 2 where id = 'company'");
  return { db, sql: sql as unknown as Sql };
}

async function balance(db: PGlite, code: string) {
  const rows = await db.query<{ bal: number }>(
    `select coalesce(sum(debit),0) - coalesce(sum(credit),0) as bal from voucher_lines where account_code = $1`,
    [code],
  );
  return Number(rows.rows[0].bal);
}

test("new depreciation keeps cost and credits a dedicated contra", async () => {
  const { db, sql } = await books();
  const first = await postFixedAssetDepreciation(sql, {
    accountId: "a1",
    code: "4005",
    name: "Vehicle",
    date: "2026-02-01",
    amount: 1000,
    requestId: "once",
  });
  assert.equal(first.repeated, false);
  assert.equal(first.newValue, 9000);
  assert.equal(await balance(db, "4005"), 10000);
  assert.equal(await balance(db, "11013"), 1000);
  assert.equal(await balance(db, first.contraCode || ""), -1000);
  const again = await postFixedAssetDepreciation(sql, {
    accountId: "a1",
    code: "4005",
    name: "Vehicle",
    date: "2026-02-01",
    amount: 1000,
    requestId: "once",
  });
  assert.equal(again.repeated, true);
  assert.equal(await balance(db, "11013"), 1000);
  const second = await postFixedAssetDepreciation(sql, {
    accountId: "a1",
    code: "4005",
    name: "Vehicle",
    date: "2026-03-01",
    amount: 1000,
    requestId: "two",
  });
  assert.equal(second.newValue, 8000);
  assert.equal(await balance(db, "4005"), 10000);
  assert.equal(await balance(db, "11013"), 2000);
  await sql.query("update accounts set fa_residual = 2000 where id = 'a1'");
  await assert.rejects(
    () => postFixedAssetDepreciation(sql, { accountId: "a1", code: "4005", name: "Vehicle", date: "2026-04-01", amount: 7000, requestId: "too-much" }),
    /cannot be more than the current value/,
  );
});

test("old direct depreciation can be reclassified once without a new expense", async () => {
  const { db, sql } = await books();
  await sql.query(
    `insert into vouchers (id, entry_no, voucher_date, voucher_type, narration, source_type, source_id)
     values ('old', 2, '2026-02-01', 'JOURNAL', 'old', $1, 'dep:a1:old')`,
    [FA_DEP_SOURCE],
  );
  await sql.query(
    `insert into voucher_lines (id, voucher_id, account_id, account_code, account_name, debit, credit) values
      ('d1', 'old', 'e1', '11013', 'Depreciation Expense', 1000, 0),
      ('d2', 'old', 'a1', '4005', 'Vehicle', 0, 1000)`,
  );
  assert.equal(await balance(db, "4005"), 9000);
  const preview = await previewDirectDepreciationReclass(sql);
  assert.equal(preview.rows.filter((row) => row.status === "eligible").length, 1);
  await assert.rejects(() => applyDirectDepreciationReclass(sql, { confirm: "no" }), /was not applied/);
  const applied = await applyDirectDepreciationReclass(sql, { confirm: "APPLY REVIEWED RECLASS" });
  assert.equal(applied.applied, 1);
  assert.equal(await balance(db, "4005"), 10000);
  assert.equal(await balance(db, "11013"), 1000);
  const contra = await db.query<{ code: string }>("select code from accounts where account_kind = 'accum-dep'");
  assert.equal(await balance(db, contra.rows[0].code), -1000);
  const rerun = await applyDirectDepreciationReclass(sql, { confirm: "APPLY REVIEWED RECLASS" });
  assert.equal(rerun.applied, 0);
  assert.equal(await balance(db, "11013"), 1000);
});
