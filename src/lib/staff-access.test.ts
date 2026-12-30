import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { ensureStaff, requireModule, STAFF_NOT_INVITED } from "./staff.ts";

function asSql(db: PGlite): Sql {
  const query = async <T>(text: string, params: unknown[] = []): Promise<T[]> => (await db.query<T>(text, params)).rows;
  return Object.assign(
    async <T>(_strings: TemplateStringsArray, ..._values: unknown[]): Promise<T[]> => {
      throw new Error("use query()");
    },
    { query },
  );
}

async function books(): Promise<Sql> {
  const db = new PGlite();
  await db.exec(`
    create table settings (id text primary key, module_flags text default '{}');
    insert into settings (id) values ('company');
    create table staff_users (id text primary key, user_id text not null, username text, name text not null, email text, role text not null, permissions text not null default '{}', is_active boolean not null default true, must_change_password boolean default false);
  `);
  return asSql(db);
}

test("the very first user of brand-new books becomes ADMIN", async () => {
  const sql = await books();
  const first = await ensureStaff(sql, "user-first");
  assert.equal(first.role, "ADMIN");
  assert.equal(first.is_active, true);
  await assert.rejects(ensureStaff(sql, "user-second"), new RegExp(STAFF_NOT_INVITED.slice(0, 20)));
});

test("an unknown user is not created and gets no access", async () => {
  const sql = await books();
  await sql.query("insert into staff_users (id, user_id, username, name, role) values ('s1','user-admin','admin','Admin','ADMIN')");
  await assert.rejects(ensureStaff(sql, "user-stranger"));
  await assert.rejects(requireModule(sql, "user-stranger", "customers", "view"));
  const rows = await sql.query("select * from staff_users where user_id = 'user-stranger'");
  assert.equal(rows.length, 0);
});

test("a deleted staff member stays locked out, even when every staff row is deleted", async () => {
  const sql = await books();
  await sql.query("insert into staff_users (id, user_id, username, name, role) values ('s1','user-admin','admin','Admin','ADMIN'), ('s2','user-gone','gone','Gone','ACCOUNTANT')");
  assert.equal((await ensureStaff(sql, "user-gone")).role, "ACCOUNTANT");
  await sql.query("delete from staff_users where user_id = 'user-gone'");
  await assert.rejects(ensureStaff(sql, "user-gone"));
  await assert.rejects(requireModule(sql, "user-gone", "customers", "view"));
  assert.equal((await sql.query("select * from staff_users where user_id = 'user-gone'")).length, 0);
  await sql.query("delete from staff_users");
  await assert.rejects(ensureStaff(sql, "user-gone"), "no second bootstrap after the books had staff");
  assert.equal((await sql.query("select * from staff_users")).length, 0);
});

test("SALES sees reports but cannot add or edit them by default", async () => {
  const { hasPerm } = await import("./permissions.ts");
  assert.equal(hasPerm("{}", "reports", "view", "SALES"), true);
  assert.equal(hasPerm("{}", "reports", "add", "SALES"), false);
  assert.equal(hasPerm("{}", "reports", "edit", "SALES"), false);
  assert.equal(hasPerm("{}", "invoices", "add", "SALES"), true);
});
