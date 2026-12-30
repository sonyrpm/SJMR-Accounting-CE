import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Sql } from "./db.ts";
import { ensureBooksReady } from "./ensure-seed.ts";
import { verifyPassword } from "./password.ts";

type BooksServer = {
  booksQuery: (text: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>;
  closeBooks: () => Promise<void>;
  initBooks: (root: string) => Promise<unknown>;
  rememberLicense: (state: Record<string, unknown>) => unknown;
};

async function books(): Promise<BooksServer> {
  const file = ["..", "..", "desktop", "books-server.mjs"].join("/");
  return import(file) as Promise<BooksServer>;
}

function serverSql(query: BooksServer["booksQuery"], lan: boolean): Sql {
  const sql = (async () => []) as unknown as Sql;
  sql.query = (async (text: string, params: unknown[] = []) => query(text, params)) as Sql["query"];
  if (lan) (sql as { lanBooks?: boolean }).lanBooks = true;
  return sql;
}

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-seed-"));
}

async function count(table: string) {
  const { booksQuery } = await books();
  const rows = await booksQuery(`select count(*)::int as n from ${table}`, []);
  return Number(rows[0]?.n || 0);
}

function resetReadyJob() {
  (globalThis as { __awBooksReadyJob__?: Promise<void> }).__awBooksReadyJob__ = undefined;
}

test("desktop books do not gain demo customers and existing demo rows stay", async () => {
  const { booksQuery, closeBooks, initBooks, rememberLicense } = await books();
  const fresh = tmpRoot();
  const kept = tmpRoot();
  const none = {
    state: "none",
    canPost: false,
    maxClients: 0,
    maxCompanies: 0,
    modules: null,
    expiresAt: null,
    trialEndsAt: null,
    nextCheckAt: null,
    offlineUntil: null,
  };
  rememberLicense({ ...none, state: "active", canPost: true });
  try {
    resetReadyJob();
    await initBooks(fresh);
    await ensureBooksReady(serverSql(booksQuery, true), { brandNew: true, empty: false });
    assert.ok(await count("accounts") > 0);
    assert.equal(await count("staff_users"), 1);
    assert.equal((await booksQuery("select username from staff_users", []))[0].username, "admin");
    assert.equal(await count("customers"), 0);
    assert.equal(await count("invoices"), 0);
    await closeBooks();

    resetReadyJob();
    await initBooks(kept);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Kept Co')");
    await booksQuery("alter table settings add column if not exists books_ready_version integer not null default 0");
    await booksQuery("update settings set books_ready_version = 24 where id = 'company'");
    await booksQuery("insert into customers (id, customer_code, name) values ('cust-sample-harbour', 'A101', 'Sample Harbour Hotel')");
    await booksQuery("insert into customers (id, customer_code, name) values ('c-real', 'C2', 'Kept Customer')");
    await booksQuery(
      "insert into invoices (id, invoice_no, customer_id) values ('inv-demo-1', '2026/0001', 'cust-sample-harbour'), ('inv-real', '2026/0002', 'c-real')",
    );
    const customers = await count("customers");
    const invoices = await count("invoices");
    assert.equal(customers, 2);
    assert.equal(invoices, 2);
    await ensureBooksReady(serverSql(booksQuery, true), { brandNew: false, empty: false });
    assert.equal(await count("customers"), customers);
    assert.equal(await count("invoices"), invoices);
    assert.equal((await booksQuery("select name from customers where id = 'c-real'", []))[0].name, "Kept Customer");
    assert.equal((await booksQuery("select name from customers where id = 'cust-sample-harbour'", []))[0].name, "Sample Harbour Hotel");
  } finally {
    rememberLicense(none);
    await closeBooks();
    fs.rmSync(fresh, { recursive: true, force: true });
    fs.rmSync(kept, { recursive: true, force: true });
  }
});

test("renamed staff are left alone and empty books still get admin", async () => {
  const { booksQuery, closeBooks, initBooks, rememberLicense } = await books();
  const renamed = tmpRoot();
  const empty = tmpRoot();
  const none = {
    state: "none",
    canPost: false,
    maxClients: 0,
    maxCompanies: 0,
    modules: null,
    expiresAt: null,
    trialEndsAt: null,
    nextCheckAt: null,
    offlineUntil: null,
  };
  rememberLicense({ ...none, state: "active", canPost: true });
  try {
    resetReadyJob();
    await initBooks(renamed);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Kept Co')");
    await booksQuery(
      "insert into staff_users (id, user_id, username, name, role, permissions, password_hash) values ('staff-sara', 'user-sara', 'sara', 'Sara', 'ADMIN', '{}', 'kept-hash')",
    );
    await ensureBooksReady(serverSql(booksQuery, true), { brandNew: false, empty: false });
    const staff = await booksQuery("select username, password_hash from staff_users order by username", []);
    assert.deepEqual(staff.map((row) => row.username), ["sara"]);
    assert.equal(staff[0].password_hash, "kept-hash");
    await closeBooks();

    resetReadyJob();
    await initBooks(empty);
    await ensureBooksReady(serverSql(booksQuery, true), { brandNew: false, empty: false });
    const admins = await booksQuery("select username, password_hash from staff_users", []);
    assert.equal(admins.length, 1);
    assert.equal(admins[0].username, "admin");
    assert.equal(await verifyPassword("admin", String(admins[0].password_hash || "")), true);
  } finally {
    rememberLicense(none);
    await closeBooks();
    fs.rmSync(renamed, { recursive: true, force: true });
    fs.rmSync(empty, { recursive: true, force: true });
  }
});
