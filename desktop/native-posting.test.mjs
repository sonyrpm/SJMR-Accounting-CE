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
import { fileURLToPath, pathToFileURL } from "node:url";

const REAL = process.env.SJMR_REAL_PG_ADMIN ? JSON.parse(process.env.SJMR_REAL_PG_ADMIN) : null;
const INSTALLED = process.env.SJMR_NATIVE_INSTALLED || "";
const skip = !REAL && !INSTALLED && "SJMR_REAL_PG_ADMIN / SJMR_NATIVE_INSTALLED not set";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");
const PROGRAM = process.env.SJMR_PROGRAM_DIR || here;
const loadProgram = (name) => import(pathToFileURL(path.join(PROGRAM, name)).href);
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

const line = { description: "Pen box", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 5 };
const cheque = { cashAccount: "1005", chequeNo: "445566", chequeDate: "2026-12-01" };
const tbDifference = async () => Math.abs(await num("select coalesce(sum(debit),0) - coalesce(sum(credit),0) from voucher_lines"));

test("accounting on a PostgreSQL company: invoice, receipt, purchase, payment and journal replay, balances and reopen", { skip, timeout: 600_000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-posting-"));
  const inst = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-posting-inst-"));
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
    const run = (name, data, user = userId, method = "POST") => call("/__desktop/fn", { name, method, data, userId: user }, trusted);
    const customer = (await rows("select id from customers order by customer_code limit 1"))[0].id;
    const before = {
      customer: await num("select balance from customers where id=$1", [customer]),
      pdc: await num("select coalesce(sum(vl.debit - vl.credit),0) from voucher_lines vl join accounts a on a.id = vl.account_id where a.code='1005'"),
      vat: await num("select coalesce(sum(vl.credit - vl.debit),0) from voucher_lines vl join accounts a on a.id = vl.account_id where a.code='6014'"),
      sales: await num("select coalesce(sum(vl.credit - vl.debit),0) from voucher_lines vl join accounts a on a.id = vl.account_id where a.type = 'REVENUE'"),
    };

    // 1. a sale paid by cheque: invoice (credit) + receipt by PDC + VAT, in one save (changes measured against the restored books)
    const sale = await run("sales.saveInvoice", { customerId: customer, invoiceDate: "2026-10-24", items: [line], paymentMethod: "CHEQUE", ...cheque });
    assert.equal(sale.json.ok, true, JSON.stringify(sale.json));
    const { id, receiptId } = sale.json.value;
    assert.ok(receiptId, "the receipt was made in the same save");
    const inv = (await rows("select total_amount, paid_amount, balance, status from invoices where id=$1", [id]))[0];
    assert.equal(Number(inv.total_amount), 105); assert.equal(Number(inv.paid_amount), 105); assert.equal(Number(inv.balance), 0); assert.equal(inv.status, "PAID");
    const near = (a, b, why) => assert.ok(Math.abs(a - b) < 0.005, `${why}: ${a} vs ${b}`);
    near(await num("select balance from customers where id=$1", [customer]), before.customer, "customer balance: invoice +105, receipt -105");
    near(await num("select coalesce(sum(vl.debit - vl.credit),0) from voucher_lines vl join accounts a on a.id = vl.account_id where a.code='1005'") - before.pdc, 105, "the cheque sits in the PDC account");
    near(await num("select coalesce(sum(vl.credit - vl.debit),0) from voucher_lines vl join accounts a on a.id = vl.account_id where a.code='6014'") - before.vat, 5, "output VAT 5.00");
    near(await num("select coalesce(sum(vl.credit - vl.debit),0) from voucher_lines vl join accounts a on a.id = vl.account_id where a.type = 'REVENUE'") - before.sales, 100, "sales 100.00");
    assert.equal(await tbDifference(), 0, "debits equal credits after the sale");

    // Discard the committed answer and resend the same request as a reconnecting window would.
    const financialSnapshot = async () => {
      const out = {};
      for (const table of ["invoices", "purchases", "receipts", "vendor_payments", "vouchers", "voucher_lines", "customers", "suppliers"])
        out[table] = await rows(`select to_jsonb(t) as row from ${table} t order by to_jsonb(t)::text collate "C"`);
      return out;
    };
    const replay = async (name, data) => {
      const requestId = crypto.randomUUID();
      const body = { name, method: "POST", data, userId, requestId };
      const first = await call("/__desktop/fn", body);
      assert.equal(first.json.ok, true, `${name}: ${JSON.stringify(first.json)}`);
      const committed = await financialSnapshot();
      const repeated = await call("/__desktop/fn", body);
      assert.equal(repeated.json.ok, true, `${name}: ${JSON.stringify(repeated.json)}`);
      assert.deepEqual(repeated.json.value, first.json.value, `${name}: replay returns the original result`);
      assert.deepEqual(await financialSnapshot(), committed, `${name}: replay changes no financial rows`);
      const saved = (await rows("select state, atomic from save_requests where request_id=$1", [requestId]))[0];
      assert.deepEqual(saved, { state: "done", atomic: true }, `${name}: request was committed transactionally`);
      return first;
    };
    const credit = await replay("sales.saveInvoice", { customerId: customer, invoiceDate: "2026-10-24", items: [line], paymentMethod: "CREDIT" });
    await replay("sales.saveReceipt", { customerId: customer, invoiceId: credit.json.value.id, amount: 105, receiptDate: "2026-10-24", paymentMethod: "PDC", cashAccount: "1005", chequeNo: "REPLAY-R", chequeDate: "2026-12-01" });
    const supplier = String((await rows("select id from suppliers order by id limit 1"))[0].id);
    const supplierBefore = await num("select balance from suppliers where id=$1", [supplier]);
    const purchase = await replay("purchases.savePurchase", { supplierId: supplier, supplierInvNo: "NATIVE-REPLAY-P", purchaseDate: "2026-10-24", items: [line], chargeType: "EXPENSE", paymentMethod: "CREDIT" });
    assert.equal(await num("select total_amount from purchases where id=$1", [purchase.json.value.id]), 105);
    await replay("purchases.saveVendorPayment", { supplierId: supplier, purchaseId: purchase.json.value.id, amount: 105, paymentDate: "2026-10-24", paymentMethod: "PDC", cashAccount: "6003", chequeNo: "REPLAY-P", chequeDate: "2026-12-01" });
    near(await num("select balance from suppliers where id=$1", [supplier]), supplierBefore, "purchase plus payment leaves the vendor balance unchanged");
    assert.equal(await tbDifference(), 0, "replayed postings remain balanced");

    // 2. a ten-line manual journal through the same server command
    await rows("insert into accounts(id, code, name, type, is_active) values ('np-expense','11005','Rent Expense','EXPENSE',true),('np-bank','1001','Bank','ASSET',true) on conflict(code) do nothing");
    const lines = Array.from({ length: 10 }, (_, i) => ({ code: i % 2 ? "1001" : "11005", debit: i % 2 ? 0 : 100, credit: i % 2 ? 100 : 0, narration: `Ledger line ${i + 1}` }));
    const posted = await replay("ledger.saveJournal", { date: "2026-10-24", refNo: "NATIVE-TEN", narration: "Ten lines in one voucher", lines });
    assert.equal(posted.json.ok, true, JSON.stringify(posted.json));
    const bad = await run("ledger.saveJournal", { date: "2026-10-24", refNo: "NATIVE-BAD", narration: "unbalanced", lines: lines.map((l, i) => (i === 9 ? { ...l, credit: 99.99 } : l)) });
    assert.equal(bad.json.ok, false, "an unbalanced journal is refused");
    assert.equal(await num("select count(*)::int from vouchers where ref_no = 'NATIVE-BAD'"), 0, "and nothing of it is stored");
    assert.equal(await tbDifference(), 0, "debits equal credits after the journal");
    const counts = { vouchers: await num("select count(*)::int from vouchers"), lines: await num("select count(*)::int from voucher_lines"), invoices: await num("select count(*)::int from invoices") };

    // 3. the books are closed and opened again: the same data, still balanced, still on PostgreSQL
    await BS.closeBooks();
    BS.rememberLicense(LIC);
    await BS.initBooks(root);
    BS.rememberLicense(LIC);
    assert.equal((await BS.databaseStatus(root)).engine, "native");
    assert.equal(await num("select count(*)::int from vouchers"), counts.vouchers);
    assert.equal(await num("select count(*)::int from voucher_lines"), counts.lines);
    assert.equal(await num("select count(*)::int from invoices"), counts.invoices);
    assert.equal(await num("select total_amount from invoices where id=$1", [id]), 105);
    near(await num("select balance from customers where id=$1", [customer]), before.customer, "customer balance after the books were opened again");
    assert.equal(await tbDifference(), 0, "still balanced after the books were opened again");
  } finally {
    BS?.setNativeProvisionerForTests(null);
    BS?.setNativeReadyCheckForTests(null);
    await BS?.closeBooks().catch(() => {});
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    BS?.rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(inst, { recursive: true, force: true });
  }
});
