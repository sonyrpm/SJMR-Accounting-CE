import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  abortCompany,
  booksQuery,
  booksStatus,
  closeBooks,
  companyLimitDecision,
  COMPANY_CHANGED,
  companySwitchMessage,
  confirmCompany,
  createCompany,
  handleBooksRequest,
  hiSecPinMatches,
  companyHiSecState,
  initBooks,
  loginLockMessage,
  openCompany,
  publicCompanyList,
  readCompanyRegistry,
  recordLogin,
  writeCompanyRegistry,
  recordLoginFailure,
  rememberLicense,
  resetLoginLocks,
} from "./books-server.mjs";

function tmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-co-"));
  // These tests send SQL and backups as a staff session, the old way. Since Fix 119 the main PC closes that route by default.
  fs.mkdirSync(path.join(root, "books"), { recursive: true });
  fs.writeFileSync(path.join(root, "books", "server-functions.json"), '{"mode":"off"}\n');
  return root;
}

function licence(maxCompanies, state) {
  rememberLicense({
    state,
    canPost: true,
    maxClients: 0,
    maxCompanies,
    modules: null,
    expiresAt: null,
    trialEndsAt: null,
    nextCheckAt: null,
    offlineUntil: null,
  });
}

async function rmRoot(root) {
  await closeBooks();
  fs.rmSync(root, { recursive: true, force: true });
}

test("the packed books server does not import app TypeScript", () => {
  const books = fs.readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  const pack = fs.readFileSync(new URL("../scripts/pack-windows.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(books, /src\/lib/);
  assert.doesNotMatch(books, /loadEnsureAuth/);
  assert.match(books, /copyCreatingAdmin/);
  assert.match(books, /\/__desktop\/companies\/confirm/);
  assert.match(books, /\/__desktop\/companies\/abort/);
  assert.match(pack, /"books-server\.mjs"/);
});

test("company limits and the public list omit paths", () => {
  assert.equal(companyLimitDecision(1, 0).ok, true);
  assert.equal(companyLimitDecision(1, 1).ok, false);
  assert.equal(companyLimitDecision(1, 1).error, "SJMR Accounting Community allows 1 companies.");
  assert.equal(companyLimitDecision(0, 1).ok, true);
  const listed = publicCompanyList({
    active: "main",
    companies: [{ id: "main", name: "Acme", path: "books/pgdata", country: "AE", createdAt: "2026-01-01" }],
  });
  assert.equal(listed.active, "main");
  assert.equal(JSON.stringify(listed).includes("pgdata"), false);
  assert.equal(JSON.stringify(listed).includes("path"), false);
});

test("existing books open unchanged as company main", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Kept')");
    await closeBooks();
    await initBooks(root);
    const reg = readCompanyRegistry(root);
    assert.equal(reg.active, "main");
    assert.equal(reg.companies.length, 1);
    assert.equal(reg.companies[0].id, "main");
    assert.equal(reg.companies[0].path, "books/pgdata");
    assert.equal(reg.companies[0].country, "AE");
    assert.equal(reg.companies[0].name, "Acme");
    const rows = await booksQuery("select name from customers where id = 'c1'");
    assert.equal(rows[0].name, "Kept");
    assert.equal(fs.existsSync(path.join(root, "books", "pgdata", "PG_VERSION")), true);
    assert.equal(fs.existsSync(path.join(root, "books", "companies")), false);
  } finally {
    await rmRoot(root);
  }
});

test("switching company opens empty books and the original data is still there", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Kept')");
    await closeBooks();
    await initBooks(root);
    const marker = path.join(root, "books", "superadmin-security.json");
    const licenceFile = path.join(root, "licensing", "license.json");
    fs.mkdirSync(path.dirname(licenceFile), { recursive: true });
    fs.writeFileSync(marker, "{\"keep\":true}");
    fs.writeFileSync(licenceFile, "{\"token\":\"stay\"}");
    fs.writeFileSync(path.join(root, "network-sessions.json"), "{\"s1\":{\"username\":\"ada\"}}");
    recordLoginFailure("ada");
    recordLoginFailure("ada");
    recordLoginFailure("ada");
    recordLoginFailure("ada");
    recordLoginFailure("ada");
    assert.match(loginLockMessage("ada"), /paused/i);
    const reg = readCompanyRegistry(root);
    reg.companies.push({
      id: "shop",
      name: "Shop",
      path: "books/companies/shop/pgdata",
      country: "AE",
      createdAt: "2026-10-05T00:00:00.000Z",
    });
    fs.mkdirSync(path.join(root, "books", "companies", "shop", "pgdata"), { recursive: true });
    fs.writeFileSync(path.join(root, "books", "companies.json"), JSON.stringify(reg, null, 2));
    await openCompany("shop");
    const fresh = await booksStatus();
    assert.equal(fresh.hasCompany, false);
    assert.equal(fresh.customers, 0);
    assert.equal(fs.readFileSync(path.join(root, "network-sessions.json"), "utf8"), "{}");
    assert.equal(companySwitchMessage("s1"), COMPANY_CHANGED);
    assert.equal(loginLockMessage("ada"), "");
    assert.equal(fs.readFileSync(marker, "utf8"), "{\"keep\":true}");
    assert.equal(fs.readFileSync(licenceFile, "utf8"), "{\"token\":\"stay\"}");
    await openCompany("main");
    const back = await booksQuery("select name from customers where id = 'c1'");
    assert.equal(back[0].name, "Kept");
    assert.equal(readCompanyRegistry(root).active, "main");
    assert.equal(fs.readFileSync(marker, "utf8"), "{\"keep\":true}");
  } finally {
    resetLoginLocks();
    await rmRoot(root);
  }
});

test("a failed create leaves no folder and the new company admin keeps the same password", async () => {
  const root = tmpRoot();
  try {
    licence(0, "active");
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Kept')");
    await closeBooks();
    await initBooks(root);
    const before = readCompanyRegistry(root).companies.length;
    await assert.rejects(() => createCompany({ name: "Nope", fail: "disk" }, null), /disk/);
    assert.equal(fs.existsSync(path.join(root, "books", "companies")), false);
    assert.equal(readCompanyRegistry(root).companies.length, before);
    assert.equal(readCompanyRegistry(root).companies.some((row) => row.name === "Nope"), false);
    const kept = await booksQuery("select name from customers where id = 'c1'");
    assert.equal(kept[0].name, "Kept");
    const admin = {
      id: "staff-ada",
      user_id: "ada-1",
      username: "ada",
      name: "Ada",
      role: "ADMIN",
      permissions: "{}",
      password_hash: "plain$same-secret",
    };
    const created = await createCompany({ name: "Branch" }, admin);
    assert.equal(created.pending, true);
    assert.equal(readCompanyRegistry(root).companies.some((row) => row.id === created.id), false);
    assert.equal(fs.existsSync(path.join(root, "books", "companies", created.id, "pgdata")), true);
    const staff = await booksQuery("select password_hash from staff_users where lower(username) = 'ada'");
    assert.equal(staff[0].password_hash, "plain$same-secret");
    const fresh = await booksStatus();
    assert.equal(fresh.hasCompany, false);
    await closeBooks();
    await initBooks(root);
    assert.equal(fs.existsSync(path.join(root, "books", "companies", created.id)), false);
    assert.equal(readCompanyRegistry(root).companies.some((row) => row.id === created.id), false);
    const keptAgain = await booksQuery("select name from customers where id = 'c1'");
    assert.equal(keptAgain[0].name, "Kept");
    const again = await createCompany({ name: "Branch" }, admin);
    const signed = await booksQuery("select password_hash from staff_users where lower(username) = 'ada'");
    assert.equal(signed[0].password_hash, "plain$same-secret");
    await confirmCompany({ name: "Branch" });
    assert.equal(readCompanyRegistry(root).active, again.id);
    const res = { statusCode: 0, body: "", setHeader() {}, end(text) { this.body = text; } };
    const req = {
      method: "POST",
      headers: {},
      socket: { remoteAddress: "127.0.0.1" },
      on(event, fn) {
        if (event === "data") fn(Buffer.from(JSON.stringify({ username: "ada", password: "same-secret" })));
        if (event === "end") fn();
      },
    };
    await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/login"), 8787);
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).ok, true);
    licence(1, "active");
    await assert.rejects(() => createCompany({ name: "Second" }, admin), /SJMR Accounting Community allows 1 companies/);
    licence(1, "trial");
    await assert.rejects(() => createCompany({ name: "Trial two" }, admin), /SJMR Accounting Community allows 1 companies/);
    assert.equal(readCompanyRegistry(root).companies.some((row) => row.name === "Second" || row.name === "Trial two"), false);
  } finally {
    rememberLicense({
      state: "none",
      canPost: false,
      maxClients: 0,
      maxCompanies: 0,
      modules: null,
      expiresAt: null,
      trialEndsAt: null,
      nextCheckAt: null,
      offlineUntil: null,
    });
    await rmRoot(root);
  }
});

function jsonReq(body, headers = {}) {
  return {
    method: "POST",
    headers,
    socket: { remoteAddress: "127.0.0.1" },
    on(event, fn) {
      if (event === "data") fn(Buffer.from(JSON.stringify(body)));
      if (event === "end") fn();
    },
  };
}

function captureRes() {
  return {
    statusCode: 0,
    body: "",
    setHeader() {},
    end(text) {
      this.body = text;
    },
  };
}

test("a backup restores only into the open company", async () => {
  const root = tmpRoot();
  try {
    licence(0, "active");
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme Trading')");
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Kept')");
    await closeBooks();
    await initBooks(root);
    const admin = {
      id: "staff-ada",
      user_id: "ada-1",
      username: "ada",
      name: "Ada",
      role: "ADMIN",
      permissions: "{}",
      password_hash: "plain$same-secret",
    };
    const north = await createCompany({ name: "North Shop" }, admin);
    await confirmCompany({ name: "North Shop" });
    assert.equal((await booksStatus()).hasCompany, false);
    const sessionId = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "ada-1" }, "127.0.0.1", "");
    licence(0, "active");
    const imported = captureRes();
    await handleBooksRequest(
      jsonReq(
        {
          version: 1,
          app: "sjmr-accounting",
          tables: { customers: [{ id: "c-restored", customer_code: "R1", name: "From North Backup" }] },
        },
        { "x-sjmr-net-session": sessionId },
      ),
      imported,
      new URL("http://127.0.0.1/__desktop/import-books"),
      8787,
    );
    assert.equal(imported.statusCode, 200, imported.body);
    assert.equal((await booksQuery("select name from customers where id = 'c-restored'"))[0].name, "From North Backup");
    await openCompany("main");
    assert.equal((await booksQuery("select name from customers where id = 'c1'"))[0].name, "Kept");
    assert.equal((await booksQuery("select id from customers where id = 'c-restored'")).length, 0);
    assert.equal((await booksQuery("select company_name from settings where id = 'company'"))[0].company_name, "Acme Trading");
    const refused = captureRes();
    const mainSession = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "ada-1" }, "127.0.0.1", "");
    licence(0, "active");
    await handleBooksRequest(
      jsonReq(
        { version: 1, app: "sjmr-accounting", tables: { customers: [{ id: "c-other", customer_code: "X", name: "Should Not Land" }] } },
        { "x-sjmr-net-session": mainSession },
      ),
      refused,
      new URL("http://127.0.0.1/__desktop/import-books"),
      8787,
    );
    assert.equal(refused.statusCode, 500);
    assert.match(refused.body, /already have company/);
    assert.equal((await booksQuery("select id from customers where id = 'c-other'")).length, 0);
    assert.equal((await booksQuery("select name from customers where id = 'c1'"))[0].name, "Kept");
    await openCompany(north.id);
    assert.equal((await booksQuery("select name from customers where id = 'c-restored'"))[0].name, "From North Backup");
    assert.equal((await booksQuery("select id from customers where id = 'c-other'")).length, 0);
    const pending = await createCompany({ name: "Temp" }, admin);
    assert.equal(fs.existsSync(path.join(root, "books", "companies", pending.id)), true);
    assert.equal(readCompanyRegistry(root).companies.some((row) => row.id === pending.id), false);
    await abortCompany();
    assert.equal(fs.existsSync(path.join(root, "books", "companies", pending.id)), false);
    assert.equal(readCompanyRegistry(root).active, north.id);
    assert.equal((await booksQuery("select name from customers where id = 'c-restored'"))[0].name, "From North Backup");
  } finally {
    rememberLicense({
      state: "none",
      canPost: false,
      maxClients: 0,
      maxCompanies: 0,
      modules: null,
      expiresAt: null,
      trialEndsAt: null,
      nextCheckAt: null,
      offlineUntil: null,
    });
    await rmRoot(root);
  }
});

test("a corrupt registry does not delete company folders", async () => {
  const root = tmpRoot();
  const logs = [];
  const orig = console.log;
  console.log = (...args) => {
    logs.push(args.map((item) => String(item)).join(" "));
  };
  try {
    licence(0, "active");
    await initBooks(root);
    await closeBooks();
    await initBooks(root);
    await closeBooks();
    for (const id of ["alpha", "beta"]) {
      fs.mkdirSync(path.join(root, "books", "companies", id, "pgdata"), { recursive: true });
      fs.writeFileSync(path.join(root, "books", "companies", id, "pgdata", "keep"), id);
    }
    fs.writeFileSync(
      path.join(root, "books", "pending-company.json"),
      JSON.stringify({ id: "alpha", previous: "main" }),
    );
    fs.writeFileSync(path.join(root, "books", "companies.json"), "{truncated");
    await initBooks(root);
    assert.equal(fs.readFileSync(path.join(root, "books", "companies", "alpha", "pgdata", "keep"), "utf8"), "alpha");
    assert.equal(fs.readFileSync(path.join(root, "books", "companies", "beta", "pgdata", "keep"), "utf8"), "beta");
    assert.ok(logs.some((line) => line.includes("companies.json unreadable - nothing deleted")));
  } finally {
    console.log = orig;
    rememberLicense({
      state: "none",
      canPost: false,
      maxClients: 0,
      maxCompanies: 0,
      modules: null,
      expiresAt: null,
      trialEndsAt: null,
      nextCheckAt: null,
      offlineUntil: null,
    });
    await rmRoot(root);
  }
});

test("a settings rename is shown on the open company without moving the others", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    await closeBooks();
    await initBooks(root);
    const reg = readCompanyRegistry(root);
    reg.companies.push({ id: "shop", name: "Shop", path: "books/companies/shop/pgdata", country: "AE", createdAt: "2026-02-01" });
    writeCompanyRegistry(root, reg);
    await booksQuery("update settings set company_name = 'Renamed Acme' where id = 'company'");
    const status = await booksStatus();
    assert.equal(status.companyName, "Renamed Acme");
    assert.equal(status.companyId, "main");
    const next = readCompanyRegistry(root);
    assert.deepEqual(next.companies.map((row) => row.id), ["main", "shop"]);
    assert.equal(next.companies[0].name, "Renamed Acme");
    assert.equal(next.companies[0].path, "books/pgdata");
    assert.equal(next.companies[1].name, "Shop");
    assert.equal(next.companies[1].path, "books/companies/shop/pgdata");
    assert.equal(next.active, "main");
  } finally {
    await rmRoot(root);
  }
});

test("a truncated registry is read from the backup copy", () => {
  const root = tmpRoot();
  try {
    const first = {
      active: "main",
      companies: [
        { id: "main", name: "Acme", path: "books/pgdata", country: "AE", createdAt: "2026-01-01" },
        { id: "shop", name: "Shop", path: "books/companies/shop/pgdata", country: "AE", createdAt: "2026-01-02" },
      ],
    };
    writeCompanyRegistry(root, first);
    writeCompanyRegistry(root, { ...first, active: "shop" });
    fs.writeFileSync(path.join(root, "books", "companies.json"), "{truncated");
    const reg = readCompanyRegistry(root);
    assert.equal(reg.active, "main");
    assert.deepEqual(reg.companies.map((row) => row.id), ["main", "shop"]);
    assert.equal(fs.existsSync(path.join(root, "books", "companies.json.bak")), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a job queued before the switch is rejected and never runs on the new books", async () => {
  const root = tmpRoot();
  const previousHost = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = "queued-company-fixture";
  try {
    licence(0, "active");
    await initBooks(root);
    licence(0, "active");
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Kept')");
    await booksQuery("begin");
    const sessionId = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "ada-1" }, "127.0.0.1", "");
    const waiting = captureRes();
    const queued = handleBooksRequest(
      jsonReq(
        {
          session: "other-window",
          text: "insert into customers (id, customer_code, name) values ('queued', 'Q', 'Queued')",
          params: [],
        },
        { "x-sjmr-net-session": sessionId, "x-sjmr-host-token": "queued-company-fixture" },
      ),
      waiting,
      new URL("http://127.0.0.1/__desktop/sql"),
      8787,
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    await createCompany({ name: "Other" }, null);
    await queued;
    assert.equal(waiting.statusCode, 500, waiting.body);
    assert.match(waiting.body, /The company is changing\. Nothing was saved\./);
    assert.equal((await booksQuery("select id from customers where id = 'queued'")).length, 0);
    assert.equal((await booksQuery("select id from customers where id = 'c1'")).length, 0);
    await abortCompany();
    assert.equal((await booksQuery("select name from customers where id = 'c1'"))[0].name, "Kept");
    assert.equal((await booksQuery("select id from customers where id = 'queued'")).length, 0);
    assert.equal((await booksStatus()).companyId, "main");
  } finally {
    if (previousHost === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN; else process.env.SJMR_HOST_OPEN_TOKEN = previousHost;
    rememberLicense({
      state: "none",
      canPost: false,
      maxClients: 0,
      maxCompanies: 0,
      modules: null,
      expiresAt: null,
      trialEndsAt: null,
      nextCheckAt: null,
      offlineUntil: null,
    });
    await rmRoot(root);
  }
});

test("during a pending create the open company is the new one and the previous name stays", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    await closeBooks();
    await initBooks(root);
    const before = readCompanyRegistry(root);
    assert.equal(before.companies[0].name, "Acme");
    const pending = await createCompany({ name: "New Shop" }, null);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Brand New')");
    const status = await booksStatus();
    assert.equal(status.companyId, pending.id);
    assert.equal(status.companyName, "New Shop");
    const next = readCompanyRegistry(root);
    assert.equal(next.active, "main");
    assert.equal(next.companies[0].id, "main");
    assert.equal(next.companies[0].name, "Acme");
    assert.equal(next.companies[0].path, "books/pgdata");
  } finally {
    await rmRoot(root);
  }
});

test("a query already running when the switch starts finishes on the old books", async () => {
  const root = tmpRoot();
  // This test holds a query by patching PGlite in this process, so it uses the old in-thread engine (Fix 225 `booksInThread`).
  fs.writeFileSync(path.join(root, "books", "protection.json"), '{"config":{"booksInThread":true}}\n');
  const href = pathToFileURL(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "@electric-sql", "pglite", "dist", "index.js"),
  ).href;
  const { PGlite } = await import(href);
  let owner = PGlite.prototype;
  while (owner && owner !== Object.prototype && !Object.prototype.hasOwnProperty.call(owner, "query")) {
    owner = Object.getPrototypeOf(owner);
  }
  const orig = owner.query;
  let release = () => {};
  let entered = false;
  owner.query = async function (...args) {
    if (String(args[0] || "").includes("/* hold */")) {
      entered = true;
      await new Promise((resolve) => {
        release = resolve;
      });
    }
    return orig.apply(this, args);
  };
  let creating = Promise.resolve(null);
  try {
    await initBooks(root);
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Kept')");
    const running = booksQuery("select name from customers where id = 'c1' /* hold */");
    for (let i = 0; i < 100 && !entered; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(entered, true);
    let settled = false;
    const finished = running.then((rows) => {
      settled = true;
      return rows;
    });
    creating = createCompany({ name: "Other" }, null);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(settled, false);
    release();
    const rows = await finished;
    assert.equal(rows[0].name, "Kept");
    await creating;
    assert.equal((await booksQuery("select id from customers where id = 'c1'")).length, 0);
  } finally {
    release();
    owner.query = orig;
    await creating.catch(() => undefined);
    await rmRoot(root);
  }
});

function booksSql() {
  const sql = async () => [];
  sql.query = (text, params = []) => booksQuery(text, params || []);
  sql.lanBooks = true;
  return sql;
}

test("cancel deletes the pending company and reopens the previous books", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Kept')");
    await closeBooks();
    await initBooks(root);
    const pending = await createCompany({ name: "Temp" }, null);
    assert.equal((await booksStatus()).pending, true);
    assert.equal(fs.existsSync(path.join(root, "books", "companies", pending.id)), true);
    await abortCompany();
    assert.equal(fs.existsSync(path.join(root, "books", "companies", pending.id)), false);
    const status = await booksStatus();
    assert.notEqual(status.pending, true);
    assert.equal(status.companyId, "main");
    assert.equal((await booksQuery("select name from customers where id = 'c1'"))[0].name, "Kept");
    assert.equal((await booksQuery("select company_name from settings where id = 'company'"))[0].company_name, "Acme");
  } finally {
    await rmRoot(root);
  }
});

function nodePin(pin) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(String(pin), salt, 100000, 32, "sha256");
  return `pbkdf2$100000$${salt.toString("base64")}$${hash.toString("base64")}`;
}

test("a new company takes its country at creation; an unknown country is refused before anything is created", async () => {
  const root = tmpRoot();
  try {
    licence(0, "active");
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    await closeBooks();
    await initBooks(root);
    const admin = { id: "staff-ada", user_id: "ada-1", username: "ada", name: "Ada", role: "ADMIN", permissions: "{}", password_hash: "plain$same-secret" };
    await assert.rejects(() => createCompany({ name: "Elsewhere", country: "ZZ" }, admin), /not available in this version/);
    assert.equal(fs.existsSync(path.join(root, "books", "companies")), false);
    assert.equal(readCompanyRegistry(root).companies.some((row) => row.name === "Elsewhere"), false);
    const made = await createCompany({ name: "Branch", country: "ae" }, admin);
    const waiting = await booksStatus();
    assert.equal(waiting.pending, true);
    assert.equal(waiting.country, "AE", "the login screen finishes the company with the country chosen at creation");
    await confirmCompany({ name: "Branch" });
    const row = readCompanyRegistry(root).companies.find((item) => item.id === made.id);
    assert.equal(row.country, "AE");
    assert.equal(publicCompanyList(readCompanyRegistry(root)).companies.find((item) => item.id === made.id).country, "AE");
    await openCompany("main");
    const second = await createCompany({ name: "No country given" }, admin);
    await confirmCompany({ name: "No country given" });
    assert.equal(readCompanyRegistry(root).companies.find((item) => item.id === second.id).country, "AE");
  } finally {
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null, expiresAt: null, trialEndsAt: null, nextCheckAt: null, offlineUntil: null });
    await rmRoot(root);
  }
});

test("a backup from another country is refused by the books server, a header-less or same-country one is accepted", async () => {
  const root = tmpRoot();
  try {
    licence(0, "active");
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme Trading')");
    await closeBooks();
    await initBooks(root);
    const admin = { id: "staff-ada", user_id: "ada-1", username: "ada", name: "Ada", role: "ADMIN", permissions: "{}", password_hash: "plain$same-secret" };
    const north = await createCompany({ name: "North Shop", country: "AE" }, admin);
    await confirmCompany({ name: "North Shop" });
    const sessionId = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "ada-1" }, "127.0.0.1", "");
    licence(0, "active");
    const post = async (extra, customerId, settings) => {
      const res = captureRes();
      const tables = { customers: [{ id: customerId, customer_code: customerId, name: customerId }], ...(settings ? { settings: [settings] } : {}) };
      await handleBooksRequest(
        jsonReq({ version: 1, app: "sjmr-accounting", ...extra, tables }, { "x-sjmr-net-session": sessionId }),
        res,
        new URL("http://127.0.0.1/__desktop/import-books"),
        8787,
      );
      return res;
    };
    const refusals = [
      ["header", () => post({ country_code: "ZZ", tax_regime: "ZZ", pack_version: "1" }, "c-zz")],
      ["regime only", () => post({ country_code: "AE", tax_regime: "ZZ" }, "c-zz")],
      ["settings row", () => post({}, "c-zz", { id: "company", company_name: "Elsewhere", country_code: "ZZ", tax_regime: "ZZ" })],
    ];
    for (const [label, send] of refusals) {
      const res = await send();
      assert.equal(res.statusCode, 500, `${label}: ${res.body}`);
      assert.match(res.body, /different country/, label);
      assert.equal((await booksQuery("select id from customers where id = 'c-zz'")).length, 0, `${label}: nothing restored`);
    }
    const same = await post({ country_code: "ae", tax_regime: "AE", pack_version: "1" }, "c-ae");
    assert.equal(same.statusCode, 200, same.body);
    assert.equal((await booksQuery("select name from customers where id = 'c-ae'"))[0].name, "c-ae");
    assert.equal(readCompanyRegistry(root).active, north.id);
  } finally {
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null, expiresAt: null, trialEndsAt: null, nextCheckAt: null, offlineUntil: null });
    await rmRoot(root);
  }
});
