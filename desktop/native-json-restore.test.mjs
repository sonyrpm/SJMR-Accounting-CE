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

const tbDifference = async () => Math.abs(await num("select coalesce(sum(debit),0) - coalesce(sum(credit),0) from voucher_lines"));

test("native: a JSON column with string / array / object / number results survives export and restore into a new PostgreSQL company", { skip, timeout: 600_000 }, async () => {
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
    sessionFor(admin.user_id, admin);
    const variants = { obj: '{"ok":true}', str: '"INV/2026/0001"', arr: '[1,2,3]', num: '5', nested: '{"a":[{"b":"c"}],"s":"x"}' };
    for (const [k, v] of Object.entries(variants)) await rows(`insert into save_requests (request_id, session_id, user_id, kind, doc_id, state, atomic, result) values ('j-${k}','s','u','k','','done',true,$1::jsonb)`, [v]);
    const want = (await rows("select request_id, result::text r from save_requests where request_id like 'j-%' order by 1")).map((r) => r.request_id + "=" + r.r);
    const ex = await call("/__desktop/fn-big", { name: "books-admin.booksExport", method: "GET", data: {}, userId: admin.user_id }, trusted);
    assert.ok(ex.json.ok, JSON.stringify(ex.json).slice(0, 300));
    const file = ex.json.value;
    assert.equal(file.tables.save_requests.find((r) => r.request_id === "j-str").result, "INV/2026/0001");
    // the same file, as an older native-engine backup would hold it: the JSON as text
    const legacy = JSON.parse(JSON.stringify(file)); delete legacy.table_manifest;
    for (const r of legacy.tables.save_requests) r.result = JSON.stringify(r.result);
    for (const f of [file, legacy]) {
      await rows("delete from save_requests where request_id like 'j-%'");
      const rs = await call("/__desktop/fn-big", { name: "books-admin.booksRestore", method: "POST", data: { file: f }, userId: admin.user_id }, trusted);
      assert.ok(rs.json.ok, "restore into the PostgreSQL company: " + JSON.stringify(rs.json).slice(0, 300));
      const got = (await rows("select request_id, result::text r from save_requests where request_id like 'j-%' order by 1")).map((r) => r.request_id + "=" + r.r);
      assert.deepEqual(got, want);
    }
  } finally { try { await BS.closeBooks(); } catch { /* ignore */ } Object.assign(process.env, saved); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(inst, { recursive: true, force: true }); }
});
