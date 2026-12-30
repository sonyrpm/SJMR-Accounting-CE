// Pre-merge review (round 2): a posting that goes through SJMR's own accounting code and the production native engine, not a hand-made SQL table.
// A real PostgreSQL company is opened by the real books server; an invoice paid by cheque (invoice + receipt + VAT + PDC) and a ten-line manual
// journal are saved through the real server functions (the same bundle the program runs); the journals, the customer balance and the trial
// balance are checked; the books are closed and opened again and everything is still there.
// Which program code runs: by default the files of this checkout. With SJMR_PROGRAM_DIR (the Windows CI step sets it to the INSTALLED program
// folder) the books server, the company-database module and the server-functions bundle are the SHIPPED files of that folder, so the test proves
// what the installer contains, not what the repository contains. Nothing is imported from src/ (no TypeScript of the checkout).
// Runs only against a real cluster:
//   SJMR_REAL_PG_ADMIN = superuser connection JSON (a throw-away server; roles and passwords are created here), or
//   SJMR_NATIVE_INSTALLED = the folder of a program install that already has its own cluster (setup + package; used by the Windows CI step).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const REAL = process.env.SJMR_REAL_PG_ADMIN ? JSON.parse(process.env.SJMR_REAL_PG_ADMIN) : null;
const INSTALLED = process.env.SJMR_NATIVE_INSTALLED || "";
const skip = !REAL && !INSTALLED && "SJMR_REAL_PG_ADMIN / SJMR_NATIVE_INSTALLED not set";

const here = process.env.SJMR_TEST_REPO ? path.join(process.env.SJMR_TEST_REPO, "desktop") : path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");
const PROGRAM = process.env.SJMR_PROGRAM_DIR || here;
const loadProgram = (name) => import(pathToFileURL(path.join(PROGRAM, name)).href);
async function programPg(programDir = PROGRAM) {
  let resolved;
  try { resolved = createRequire(path.join(programDir, "books-server.mjs")).resolve("pg"); }
  catch { throw new Error("pg of the program not found; the fault cannot be injected"); }
  const mod = await import(pathToFileURL(resolved).href);
  return mod.default ?? mod;
}
// the program files are loaded only when the test runs (a skipped run must not need them)
let BS = null;
let N = null;
const HOST_TOKEN = "host-token-posting";
const trusted = { "x-sjmr-host-token": HOST_TOKEN };
const LIC = { state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null, moduleOn: ["postgresEngine"], expiresAt: null, trialEndsAt: null, nextCheckAt: null, offlineUntil: null };

const captureRes = () => ({ statusCode: 0, body: "", setHeader() {}, end(t) { this.body = String(t || ""); } });
const jsonReq = (body, headers = {}, method = "POST") => ({ method, headers, socket: { remoteAddress: "127.0.0.1" }, on(ev, fn) { if (ev === "data" && method === "POST") fn(Buffer.from(JSON.stringify(body))); if (ev === "end") fn(); } });
const sessions = new Map();
/** The main PC window signs in as a staff user: a real session of the books server that is loaded (same as the program's own window). */
function sessionFor(userId, row) {
  if (!sessions.has(userId)) sessions.set(userId, { "x-sjmr-net-session": BS.recordLogin({ username: row.username, name: row.name, role: row.role, user_id: userId }, "127.0.0.1", "") });
  return sessions.get(userId);
}
async function call(pathname, body, headers = trusted, method = "POST") {
  if (headers["x-sjmr-host-token"] && body && body.userId) headers = { ...headers, ...sessionFor(body.userId, { username: "admin", name: "Admin", role: "ADMIN" }) };
  const res = captureRes();
  await BS.handleBooksRequest(jsonReq(body, headers, method), res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
}
const rows = (text, params = []) => BS.booksQuery(text, params);
const num = async (text, params = []) => Number(Object.values((await rows(text, params))[0])[0]);

/** Roles, connection files and (for PostgreSQL older than 17) a company-database step, for a throw-away server. */
async function prepareCluster(root, instDir) {
  const nd = path.join(root, "books", "native");
  fs.mkdirSync(nd, { recursive: true });
  if (INSTALLED) {
    for (const f of ["cluster.json", "app.pass", "maint.pass"]) fs.copyFileSync(path.join(INSTALLED, "books", "native", f), path.join(nd, f));
    fs.copyFileSync(path.join(INSTALLED, "database-engine.json"), path.join(instDir, "database-engine.json"));
    fs.mkdirSync(path.join(instDir, "pgsql", "bin"), { recursive: true });
    for (const b of ["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "pg_controldata", "pg_amcheck", "psql"]) fs.writeFileSync(path.join(instDir, "pgsql", "bin", b), "");
    return { realProvisioner: true };
  }
  const { default: pg } = await import("pg");
  const su = new pg.Client({ ...REAL, database: "postgres" });
  await su.connect();
  const appPw = "a".repeat(32) + Date.now(), maintPw = "m".repeat(32) + Date.now();
  await su.query("do $$ begin if not exists (select 1 from pg_roles where rolname='sjmr_app') then create role sjmr_app login; end if; if not exists (select 1 from pg_roles where rolname='sjmr_maint') then create role sjmr_maint login createdb createrole; end if; end $$");
  await su.query(`alter role sjmr_app password '${appPw}'`);
  await su.query(`alter role sjmr_maint password '${maintPw}'`);
  await su.query("grant sjmr_app to sjmr_maint");
  await su.query("grant connect on database postgres to sjmr_maint");
  const version = Number((await su.query("show server_version_num")).rows[0].server_version_num);
  const clusterId = (await su.query("select system_identifier::text as id from pg_control_system()")).rows[0].id;
  await su.end();
  fs.writeFileSync(path.join(nd, "cluster.json"), JSON.stringify({ host: "127.0.0.1", port: REAL.port, user: "sjmr_app" }));
  fs.writeFileSync(path.join(nd, "app.pass"), appPw + "\n");
  fs.writeFileSync(path.join(nd, "maint.pass"), maintPw + "\n");
  fs.writeFileSync(path.join(instDir, "database-engine.json"), '{"schema":1,"defaultEngine":"native","preview":true}');
  fs.mkdirSync(path.join(instDir, "pgsql", "bin"), { recursive: true });
  for (const b of ["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "pg_controldata", "pg_amcheck", "psql"]) fs.writeFileSync(path.join(instDir, "pgsql", "bin", b), "");
  return { realProvisioner: version >= 170000, clusterId, appPw, version };
}

/** Stand-in for the elevated create-db step on PostgreSQL 16 (the real one needs the PostgreSQL 17+ built-in locale). */
function compatProvisioner(info) {
  return async ({ companyDir, companyId }) => {
    const { default: pg } = await import("pg");
    const database = N.companyDbName(companyId);
    const su = new pg.Client({ ...REAL, database: "postgres" });
    await su.connect();
    await su.query("do $$ begin if not exists (select 1 from pg_roles where rolname='sjmr_owner') then create role sjmr_owner nologin; end if; end $$");
    await su.query(`create database "${database}" owner sjmr_owner template template0 encoding UTF8 lc_collate 'C' lc_ctype 'C'`);
    await su.query(`revoke all on database "${database}" from public`);
    await su.query(`grant connect on database "${database}" to sjmr_app`);
    await su.end();
    const inDb = new pg.Client({ ...REAL, database });
    await inDb.connect();
    await inDb.query("revoke all on schema public from public; grant usage, create on schema public to sjmr_app");
    await inDb.end();
    N.writeNewNativeDescriptor(companyDir, { companyId, database, clusterId: info.clusterId });
    return { ok: true, database };
  };
}

let bundleDir = "";
async function useBundle() {
  if (bundleDir) return bundleDir;
  if (process.env.SJMR_PROGRAM_DIR) {
    // the installed program: its own server-functions bundle (installed next to books-server.mjs)
    assert.ok(fs.existsSync(path.join(PROGRAM, "server-fns")), "the installed program has a server-functions bundle");
    bundleDir = PROGRAM;
  } else {
    const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
    bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-posting-bundle-"));
    await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  }
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}


const tbDifference = async () => Math.abs(await num("select coalesce(sum(debit),0)-coalesce(sum(credit),0) from voucher_lines"));

test("real PostgreSQL: lost answers, same-id races and refused commits never double-post", { skip, timeout: 600_000 }, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-lost-answer-"));
  const inst = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-lost-inst-"));
  const saved = { ...process.env };
  try {
    const info = await prepareCluster(root, inst);
    BS = await loadProgram("books-server.mjs");
    N = await loadProgram("native-company-db.mjs");
    process.env.SJMR_ENGINE_INSTALL_DIR = inst;
    process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
    delete process.env.SJMR_NATIVE_CONN; delete process.env.SJMR_NATIVE_ENGINE;
    BS.setNativeProvisionerForTests(info.realProvisioner ? async ({ root: r, companyDir, companyId }) => N.createNativeCompany({ root: r, companyDir, companyId }) : compatProvisioner(info));
    BS.setNativeReadyCheckForTests(async () => ({ ok: true }));
    await useBundle();
    BS.rememberLicense(LIC);
    await BS.initBooks(root);
    BS.rememberLicense(LIC);
    // the first company becomes a PostgreSQL company before anything is saved (the real setup path)
    const start = captureRes();
    await BS.handleBooksRequest(jsonReq({ action: "start", profile: { name: "Native Posting Co", country: "AE" } }, { ...trusted, "content-type": "application/json" }), start, new URL("http://127.0.0.1/__desktop/first-company"), 18765);
    assert.equal(start.statusCode, 200, start.body);
    assert.equal((await BS.databaseStatus(root)).engine, "native", "the books are on PostgreSQL");
    const who = await rows("select current_user as u, current_database() as d");
    assert.equal(who[0].u, "sjmr_app");
    await rows("insert into settings (id, company_name, country_code, tax_regime) values ('company', 'Native Posting Co', 'AE', 'AE') on conflict (id) do nothing");
    BS.rememberLicense(LIC);
    const finish = captureRes();
    await BS.handleBooksRequest(jsonReq({ action: "finish" }, { ...trusted, "content-type": "application/json" }), finish, new URL("http://127.0.0.1/__desktop/first-company"), 18765);
    assert.equal(finish.statusCode, 200, finish.body);
    BS.rememberLicense(LIC);
    // a company with a real chart of accounts, tax rates, customers and history: the demo company, restored by the program's own loader into a
    // NEW PostgreSQL company (the same importBooks as a backup restore). The data file is data, not code.
    const demo = JSON.parse(fs.readFileSync(path.join(repo, "public", "demo", "sjmr-demo-uae.json"), "utf8"));
    const made = await BS.createDemoCompany({ country: "AE", file: demo }, null);
    BS.rememberLicense(LIC);
    const desc = JSON.parse(fs.readFileSync(path.join(root, "books", "companies", made.id, "storage.json"), "utf8"));
    assert.equal(desc.engine, "native", "the demo company is a PostgreSQL company");
    assert.equal(await num("select count(*)::int from invoices"), demo.tables.invoices.length, "every demo invoice was restored");
    assert.equal(await tbDifference(), 0, "the restored books balance");
    const admin = (await rows("select user_id, username, name, role from staff_users where role = 'ADMIN' and is_active = true order by username limit 1"))[0];
    assert.ok(admin, "the demo has an administrator");
    sessionFor(admin.user_id, admin);
    const userId = admin.user_id;

    const customer = (await rows("select id from customers order by customer_code limit 1"))[0].id;
    const supplier = (await rows("select id from suppliers order by supplier_code limit 1"))[0].id;
    const item = (await rows("select id from items where is_service = false and stock_qty > 5 order by id limit 1"))[0].id;
    const cash = (await rows("select code from accounts where account_kind = 'cash' and is_active = true order by code limit 1"))[0].code;
    const items = [{ itemId: item, description: "Lost answer stock", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 5 }];
    const beforeTables = ["invoices", "invoice_items", "receipts", "credit_notes", "purchases", "purchase_items", "vendor_payments", "debit_notes", "vouchers", "voucher_lines", "customers", "suppliers", "items", "stock_movements", "settings"];
    const snapshot = async () => {
      const result = {};
      for (const table of beforeTables) result[table] = await rows(`select to_jsonb(t) as row from ${table} t order by to_jsonb(t)::text collate "C"`);
      return result;
    };
    const id = () => crypto.randomUUID();
    const body = (name, data, requestId) => ({ name, data, requestId, method: "POST", userId });
    const send = (b) => call("/__desktop/fn", b);
    const lost = async (name, data, table, stockDelta = 0, voucherDelta = 1) => {
      const requestId = id(), b = body(name, data, requestId);
      const beforeCount = await num(`select count(*) from ${table}`);
      const beforeVouchers = await num("select count(*) from vouchers");
      const beforeStock = await num("select stock_qty from items where id=$1", [item]);
      const res = captureRes(); let dropped = false, failure = "";
      res.end = (text) => { dropped = true; if (res.statusCode >= 400) failure = String(text); }; // drop the actual host answer after the commit/result recording
      await BS.handleBooksRequest(jsonReq(b, { ...trusted, ...sessionFor(userId, admin) }), res, new URL("http://127.0.0.1/__desktop/fn"), 18765);
      assert.equal(res.statusCode, 200, `${name}: ${failure}`); assert.equal(dropped, true); assert.equal(res.body, "");
      const stored = (await rows("select state, atomic, result from save_requests where request_id=$1", [requestId]))[0];
      assert.equal(stored.state, "done", name); assert.equal(stored.atomic, true, name);
      assert.equal(await num(`select count(*) from ${table}`), beforeCount + 1, `${name}: exactly one document`);
      assert.equal(await num("select count(*) from vouchers"), beforeVouchers + voucherDelta, `${name}: exactly the expected posting vouchers`);
      assert.ok(Math.abs(await num("select stock_qty from items where id=$1", [item]) - beforeStock - stockDelta) < 0.000001, `${name}: stock moves once`);
      const committed = await snapshot();
      const retry = await send(b);
      assert.equal(retry.json.ok, true, JSON.stringify(retry.json));
      assert.deepEqual(retry.json.value, stored.result, `${name}: original result`);
      assert.deepEqual(await snapshot(), committed, `${name}: no second posting, stock, balance or number change`);
      assert.equal(await num("select coalesce(sum(debit),0)-coalesce(sum(credit),0) from voucher_lines"), 0);
      return stored.result;
    };
    let invoice, purchase;
    await t.test("tax invoice", async () => { invoice = await lost("sales.saveInvoice", { customerId: customer, invoiceDate: "2026-10-24", items, paymentMethod: "CREDIT" }, "invoices", -1); });
    await t.test("receipt", async () => { await lost("sales.saveReceipt", { customerId: customer, invoiceId: invoice.id, amount: 20, receiptDate: "2026-10-24", paymentMethod: "CASH", cashAccount: cash }, "receipts"); });
    await t.test("credit note", async () => { await lost("sales.saveCreditNote", { customerId: customer, invoiceId: invoice.id, amount: 10.5, creditDate: "2026-10-24", reason: "Goods returned" }, "credit_notes", 0); });
    await t.test("purchase bill", async () => { purchase = await lost("purchases.savePurchase", { supplierId: supplier, supplierInvNo: "LOST-ANSWER-P", purchaseDate: "2026-10-24", items, chargeType: "STOCK", paymentMethod: "CREDIT" }, "purchases", 1); });
    await t.test("vendor payment", async () => { await lost("purchases.saveVendorPayment", { supplierId: supplier, purchaseId: purchase.id, amount: 20, paymentDate: "2026-10-24", paymentMethod: "CASH", cashAccount: cash }, "vendor_payments"); });
    await t.test("debit note", async () => { await lost("purchases.saveDebitNote", { supplierId: supplier, purchaseId: purchase.id, amount: 10.5, debitDate: "2026-10-24", reason: "Goods returned" }, "debit_notes", 0); });
    const journal = (ref) => ({ date: "2026-10-24", refNo: ref, narration: ref, lines: [{ code: "11005", debit: 12, credit: 0 }, { code: "1001", debit: 0, credit: 12 }] });
    await t.test("manual journal", async () => { await lost("ledger.saveJournal", journal("LOST-JV"), "vouchers"); });
    await t.test("POS bill", async () => { await lost("pos.savePosSale", { requestKey: id(), customerId: customer, invoiceDate: "2026-10-24", items, discount: 0, tendered: 105, paymentMethod: "CASH", cashAccount: cash }, "invoices", -1, 2); });
    await t.test("a non-atomic save with a lost answer and missing request row is not automatically resent", async () => {
      const pg = await programPg();
      const original = pg.Client.prototype.query, realFetch = globalThis.fetch, realWindow = globalThis.window;
      const client = await import(pathToFileURL(path.join(repo, "src/lib/server-fn-client.ts")).href);
      const requestId = id(), before = await num("select count(*) from customers");
      let sends = 0, injected = 0;
      pg.Client.prototype.query = function(text, ...args) {
        if (typeof text === "string" && /^insert into save_requests/i.test(text.trim()) && args[0]?.[0] === requestId) { injected++; return Promise.reject(new Error("Synthetic failed request-row write")); }
        return original.call(this, text, ...args);
      };
      globalThis.window = { sessionStorage: { getItem: () => null } };
      client.setServerBooksCheck(async () => true); client.setSaveRetryDelays([0, 0]); client.forgetFnStatus();
      globalThis.fetch = async (url, init) => {
        if (String(url).includes("fn-status")) return new Response(JSON.stringify({ mode: "all", names: ["masters.saveCustomer"] }), { status: 200 });
        sends++;
        const response = await send(JSON.parse(init.body));
        assert.equal(response.json.ok, true, JSON.stringify(response.json));
        throw new Error("Synthetic lost answer after autocommit");
      };
      try {
        await assert.rejects(() => client.callOnMainPc("masters.saveCustomer", "POST", { name: "Lost non-atomic answer" }, userId, requestId));
        assert.equal(injected, 1, "the fault reached the program's own pg module");
        assert.equal(sends, 1, "a non-transactional change is never automatically sent twice");
        assert.equal(await num("select count(*) from customers"), before + 1);
        assert.equal(await num("select count(*) from save_requests where request_id=$1", [requestId]), 0, "the request-row failure was actually injected");
      } finally {
        pg.Client.prototype.query = original; globalThis.fetch = realFetch;
        if (realWindow === undefined) delete globalThis.window; else globalThis.window = realWindow;
        client.setServerBooksCheck(null); client.setSaveRetryDelays(null); client.forgetFnStatus();
      }
    });
    await t.test("two windows send the same request id concurrently", async () => {
      const b = body("ledger.saveJournal", journal("RACE-JV"), id());
      const before = await num("select count(*) from vouchers");
      const answers = await Promise.all([send(b), send(b)]);
      assert.ok(answers.some(r => r.json.ok));
      for (const answer of answers) assert.ok(answer.json.ok || ["save-already-done", "save-partial"].includes(answer.json.code), JSON.stringify(answer.json));
      assert.equal(await num("select count(*) from vouchers"), before + 1);
      const committed = await snapshot();
      assert.equal((await send(b)).json.ok, true);
      assert.deepEqual(await snapshot(), committed);
    });
    await t.test("ROLLBACK answer cannot be reported saved, uncertain commit cannot be repeated", async () => {
      const pg = await programPg();
      const original = pg.Client.prototype.query;
      let fault = "", injected = 0;
      pg.Client.prototype.query = async function(text, ...args) {
        if (typeof text === "string" && /^\s*commit\s*;?\s*$/i.test(text) && fault) {
          const mode = fault; fault = ""; injected++;
          if (mode === "rollback") { await original.call(this, "rollback"); return { command: "ROLLBACK", rows: [], fields: [] }; }
          await original.call(this, text, ...args);
          throw Object.assign(new Error("Synthetic lost COMMIT answer"), { code: "ECONNRESET" });
        }
        return original.call(this, text, ...args);
      };
      try {
        for (const mode of ["rollback", "uncertain"]) {
          const b = body("ledger.saveJournal", journal(`COMMIT-${mode}`), id());
          const before = await num("select count(*) from vouchers"); fault = mode; injected = 0;
          const first = await send(b);
          assert.equal(injected, 1, "the fault reached the program's own pg module");
          assert.equal(first.json.ok, false, JSON.stringify(first.json));
          assert.equal(first.json.code, mode === "rollback" ? "COMMIT_ROLLED_BACK" : "COMMIT_UNCERTAIN");
          assert.equal(await num("select count(*) from vouchers"), before + (mode === "uncertain" ? 1 : 0));
          const committed = await snapshot();
          if (mode === "uncertain") { const retry = await send(b); assert.equal(retry.json.ok, false); assert.deepEqual(await snapshot(), committed); }
          else { assert.equal((await send(b)).json.ok, true); assert.equal(await num("select count(*) from vouchers"), before + 1); }
        }
      } finally { pg.Client.prototype.query = original; }
    });
  } finally {
    BS?.setNativeProvisionerForTests(null);
    BS?.setNativeReadyCheckForTests(null);
    await BS?.closeBooks().catch(() => {});
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    BS?.rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(inst, { recursive: true, force: true });
    if (bundleDir && bundleDir !== PROGRAM) fs.rmSync(bundleDir, { recursive: true, force: true });
  }
});


test("fault injection uses the installed program's own pg copy", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-driver-copy-"));
  try {
    const require = createRequire(import.meta.url);
    const packageDir = path.dirname(require.resolve("pg/package.json"));
    fs.mkdirSync(path.join(folder, "node_modules"), { recursive: true });
    fs.cpSync(packageDir, path.join(folder, "node_modules", "pg"), { recursive: true });
    for (const dep of Object.keys(require("pg/package.json").dependencies)) {
      const entry = require.resolve(dep);
      let dir = path.dirname(entry);
      while (!fs.existsSync(path.join(dir, "package.json"))) dir = path.dirname(dir);
      fs.symlinkSync(dir, path.join(folder, "node_modules", dep), "junction");
    }
    const checkout = await import("pg");
    const installed = await programPg(folder);
    assert.notEqual(installed.Client, checkout.default.Client, "fixture has separate driver instances");
    const actual = createRequire(path.join(folder, "books-server.mjs"))("pg");
    let injected = 0;
    const original = installed.Client.prototype.query;
    installed.Client.prototype.query = function () { injected++; return "injected"; };
    try { assert.equal(new actual.Client().query("commit"), "injected"); assert.equal(injected, 1); }
    finally { installed.Client.prototype.query = original; }
    assert.equal(checkout.default.Client.prototype.query === original, false, "checkout driver is untouched");
  } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
