import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { deleteCompanyData, listDeletedCompanies, purgeDeletedCompany, refuseCompanyDelete } from "./company-delete.mjs";
import { closeBooks, confirmCompany, createCompany, deleteCompany, handleBooksRequest, initBooks, openCompany, readCompanyRegistry, rememberLicense } from "./books-server.mjs";

function root() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-del-"));
  fs.mkdirSync(path.join(dir, "books"), { recursive: true });
  fs.writeFileSync(path.join(dir, "books", "server-functions.json"), '{"mode":"off"}\n');
  return dir;
}

function pureSetup() {
  const dir = root();
  const mk = (rel) => {
    fs.mkdirSync(path.join(dir, rel, "pgdata"), { recursive: true });
    fs.writeFileSync(path.join(dir, rel, "pgdata", "PG_VERSION"), "17");
  };
  fs.mkdirSync(path.join(dir, "books", "pgdata"), { recursive: true });
  mk("books/companies/shop");
  fs.mkdirSync(path.join(dir, "books", "year-end-backups", "shop"), { recursive: true });
  fs.writeFileSync(path.join(dir, "books", "year-end-backups", "shop", "y.json"), "{}");
  const reg = {
    active: "main",
    companies: [
      { id: "main", name: "Acme", path: "books/pgdata", country: "AE" },
      { id: "shop", name: "Shop", path: "books/companies/shop/pgdata", country: "AE" },
    ],
  };
  const calls = { registry: null, forgot: "", order: [] };
  const input = (extra = {}) => ({
    root: dir,
    reg,
    id: "shop",
    keepCopy: true,
    actor: "Developer",
    safetyDir: path.join(dir, "books", "safety-copies"),
    writeRegistry: (next) => {
      calls.order.push(fs.existsSync(path.join(dir, "books", "companies", "shop")) ? "registry-before-remove" : "registry-after-rename");
      calls.registry = next;
    },
    forgetMarker: (p) => { calls.forgot = p; },
    listCopies: () => [],
    ...extra,
  });
  return { dir, reg, calls, input };
}

test("refusals: unknown, open, only company, pending", () => {
  const reg = { active: "main", companies: [{ id: "main", name: "A" }, { id: "x", name: "X" }] };
  assert.throws(() => refuseCompanyDelete({ reg, id: "nope" }), /Unknown company/);
  assert.throws(() => refuseCompanyDelete({ reg, id: "main" }), /is open/);
  assert.throws(() => refuseCompanyDelete({ reg, id: "x", pending: true }), /being set up/);
  assert.throws(() => refuseCompanyDelete({ reg: { active: "x", companies: [{ id: "x", name: "X" }] }, id: "x" }), /open|only/);
  assert.equal(refuseCompanyDelete({ reg, id: "x" }).id, "x");
});

test("delete keeps a copy, removes the folder, the year-end backups and the registry row", () => {
  const { dir, calls, input } = pureSetup();
  try {
    const out = deleteCompanyData(input());
    assert.ok(out.keptAs.startsWith("shop-"));
    assert.equal(fs.existsSync(path.join(dir, "books", "companies", "shop")), false);
    assert.equal(fs.existsSync(path.join(dir, "books", "year-end-backups", "shop")), false);
    assert.deepEqual(calls.registry.companies.map((c) => c.id), ["main"]);
    assert.equal(calls.order[0], "registry-after-rename");
    assert.ok(calls.forgot.endsWith(path.join("shop", "pgdata")));
    const kept = listDeletedCompanies(dir);
    assert.equal(kept.length, 1);
    assert.equal(kept[0].name, "Shop");
    assert.equal(fs.existsSync(path.join(dir, "deleted-companies", out.keptAs, "books", "pgdata", "PG_VERSION")), true);
    assert.equal(fs.existsSync(path.join(dir, "deleted-companies", out.keptAs, "year-end-backups", "y.json")), true);
    assert.match(fs.readFileSync(path.join(dir, "books", "company-delete.log"), "utf8"), /DELETE_COMPANY/);
    assert.throws(() => purgeDeletedCompany(dir, "../x"), /Unknown copy/);
    assert.throws(() => purgeDeletedCompany(dir, "nothing"), /Unknown copy/);
    purgeDeletedCompany(dir, kept[0].key, "Developer");
    assert.equal(listDeletedCompanies(dir).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("without a kept copy nothing is left, and a failed registry write puts the folder back", () => {
  const { dir, input } = pureSetup();
  try {
    assert.throws(() => deleteCompanyData(input({ writeRegistry: () => { throw new Error("disk full"); } })), /disk full/);
    assert.equal(fs.existsSync(path.join(dir, "books", "companies", "shop", "pgdata", "PG_VERSION")), true);
    assert.deepEqual(fs.readdirSync(path.join(dir, "books", "companies")), ["shop"]);
    const out = deleteCompanyData(input({ keepCopy: false }));
    assert.equal(out.keptAs, "");
    assert.equal(listDeletedCompanies(dir).length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a company whose books lie outside the data folder is never touched", () => {
  const { dir, reg, input } = pureSetup();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-out-"));
  try {
    reg.companies[1].path = path.join(outside, "pgdata");
    assert.throws(() => deleteCompanyData(input()), /not inside/);
    assert.equal(fs.existsSync(outside), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("real books server: delete a second company, the open one is refused, the typed name is checked by the route", async () => {
  const dir = root();
  try {
    rememberLicense({ state: "active", canPost: true, maxClients: 0, maxCompanies: 5, modules: null, expiresAt: null, trialEndsAt: null, nextCheckAt: null, offlineUntil: null });
    await initBooks(dir);
    const made = await createCompany({ name: "Branch" }, null);
    await confirmCompany({ name: "Branch" });
    await assert.rejects(() => deleteCompany(made.id, {}), /is open/);
    await openCompany("main");
    const before = fs.existsSync(path.join(dir, "books", "companies", made.id));
    assert.equal(before, true);
    const done = await deleteCompany(made.id, { keepCopy: true, actor: "Developer" });
    assert.equal(done.deletedName, "Branch");
    assert.equal(fs.existsSync(path.join(dir, "books", "companies", made.id)), false);
    assert.deepEqual(readCompanyRegistry(dir).companies.map((c) => c.id), ["main"]);
    assert.equal(listDeletedCompanies(dir).length, 1);
    await assert.rejects(() => deleteCompany("main", {}), /is open/);
    // route: not the Developer on the main PC = refused
    const res = { statusCode: 0, body: "", setHeader() {}, end(text) { this.body = text; } };
    const req = { method: "POST", headers: {}, socket: { remoteAddress: "127.0.0.1" }, on(e, fn) { if (e === "data") fn(Buffer.from("{}")); if (e === "end") fn(); } };
    await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/companies/delete"), 8787);
    assert.equal(res.statusCode, 403);
  } finally {
    await closeBooks();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
