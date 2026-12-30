import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  abortCompany,
  booksQuery,
  closeBooks,
  createCompany,
  initBooks,
  openCompany,
  readCompanyRegistry,
  rememberLicense,
  safeCompanyFolderId,
} from "./books-server.mjs";

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-cosafe-"));
}

function licence() {
  rememberLicense({ state: "active", canPost: true, maxClients: 0, maxCompanies: 0, modules: null, expiresAt: null, trialEndsAt: null, nextCheckAt: null, offlineUntil: null });
}

async function rmRoot(root) {
  await closeBooks();
  fs.rmSync(root, { recursive: true, force: true });
}

/** Main company with a customer, registered, plus a second company folder "shop". */
async function twoCompanies(root) {
  await initBooks(root);
  await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
  await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Kept')");
  await closeBooks();
  await initBooks(root);
  const reg = readCompanyRegistry(root);
  reg.companies.push({ id: "shop", name: "Shop", path: "books/companies/shop/pgdata", country: "AE", createdAt: "2026-10-05T00:00:00.000Z" });
  fs.mkdirSync(path.join(root, "books", "companies", "shop", "pgdata"), { recursive: true });
  fs.writeFileSync(path.join(root, "books", "companies.json"), JSON.stringify(reg, null, 2));
}

test("only a program-written folder id is ever used as a company folder", () => {
  assert.equal(safeCompanyFolderId("7c1d2a3e-0b2f-4c11-9a3e-0123456789ab"), true);
  for (const bad of ["", "..", "../pgdata", "a/b", "a\\b", "x..y"]) assert.equal(safeCompanyFolderId(bad), false, bad);
});

test("another company cannot be opened while a new company is waiting to be finished", async () => {
  const root = tmpRoot();
  try {
    licence();
    await twoCompanies(root);
    const created = await createCompany({ name: "Branch" }, null);
    assert.equal(created.pending, true);
    await assert.rejects(() => openCompany("main"), /new company is being set up/i);
    // the open books are still the pending company's (empty), so Finish writes where it should
    const customers = await booksQuery("select count(*)::int as n from customers");
    assert.equal(customers[0].n, 0);
    await abortCompany();
    await openCompany("main");
    const back = await booksQuery("select name from customers where id = 'c1'");
    assert.equal(back[0].name, "Kept");
  } finally {
    await rmRoot(root);
  }
});

test("cancel never deletes outside the companies folder, even with a hand-edited pending file", async () => {
  const root = tmpRoot();
  try {
    licence();
    await twoCompanies(root);
    await createCompany({ name: "Branch" }, null);
    const marker = path.join(root, "books", "pending-company.json");
    const pending = JSON.parse(fs.readFileSync(marker, "utf8"));
    fs.writeFileSync(marker, JSON.stringify({ ...pending, id: "../pgdata", previous: "main" }));
    await abortCompany();
    assert.equal(fs.existsSync(path.join(root, "books", "pgdata", "PG_VERSION")), true, "the main books folder is still there");
    const back = await booksQuery("select name from customers where id = 'c1'");
    assert.equal(back[0].name, "Kept");
  } finally {
    await rmRoot(root);
  }
});

test("two company switches at the same time run one after the other", async () => {
  const root = tmpRoot();
  try {
    await twoCompanies(root);
    const results = await Promise.allSettled([openCompany("shop"), openCompany("main"), openCompany("shop"), openCompany("main")]);
    assert.deepEqual(results.map((r) => r.status), ["fulfilled", "fulfilled", "fulfilled", "fulfilled"]);
    assert.equal(readCompanyRegistry(root).active, "main");
    const open = await booksQuery("select name from customers where id = 'c1'");
    assert.equal(open[0].name, "Kept", "the open books are the registry's active company");
  } finally {
    await rmRoot(root);
  }
});

test("old books that already hold a country keep it when they are first registered", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name, country_code) values ('company', 'Tara Traders', 'IN')");
    await closeBooks();
    fs.rmSync(path.join(root, "books", "companies.json"), { force: true });
    await initBooks(root);
    assert.equal(readCompanyRegistry(root).companies[0].country, "IN");
  } finally {
    await rmRoot(root);
  }
});
