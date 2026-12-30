import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as N from "./native-company-db.mjs";
import { parseArgs, main, EXIT } from "./native-cluster-cli.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-ncdb-"));

test("names, folders and the elevated command carry no secret", () => {
  assert.equal(N.companyDbName("1f0c2a9e-AB12-4c", "abc123"), "sjmr_c_1f0c2a9eab124c_abc123");
  assert.match(N.companyDbName("x"), /^sjmr_c_x_[0-9a-f]{6}$/);
  assert.ok(N.companyDbName("f".repeat(64)).length <= 63);
  assert.throws(() => N.companyDbName("x;drop"), /not valid/);
  assert.equal(N.companyDirAllowed("/r", "/r/books"), true);
  assert.equal(N.companyDirAllowed("/r", "/r/books/companies/abc"), true);
  assert.equal(N.companyDirAllowed("/r", "/r/books/companies/abc/x"), false);
  assert.equal(N.companyDirAllowed("/r", "/r/other"), false);
  const cmd = N.elevatedCreateDbCommand("C:\\SJMR", "C:\\SJMR", "C:\\SJMR\\books\\companies\\id1", "id1");
  assert.match(cmd, /-Verb RunAs -Wait -PassThru/);
  assert.match(cmd, /create-db --root "C:\\SJMR" --install "C:\\SJMR" --company-dir "C:\\SJMR\\books\\companies\\id1" --company "id1"/);
  assert.doesNotMatch(cmd, /password|\.pass\b/i);
  assert.equal(parseArgs(["create-db", "--root", "a", "--install", "b", "--company", "x"]).ok, false);
  assert.equal(parseArgs(["create-db", "--root", "a", "--install", "b", "--company-dir", "a/books", "--company", "x y"]).ok, false);
});

test("app side: refused UAC or no cluster = clear error, nothing created; only Windows", async () => {
  const root = tmp();
  const dir = path.join(root, "books", "companies", "c1");
  assert.equal((await N.requestNativeCompanyDb({ installDir: root, root, companyDir: dir, companyId: "c1", platform: "linux" })).code, "NOT_WINDOWS");
  assert.equal((await N.requestNativeCompanyDb({ installDir: root, root, companyDir: dir, companyId: "c1", platform: "win32" })).code, "NO_CLUSTER");
  fs.mkdirSync(path.join(root, "books", "native"), { recursive: true });
  fs.writeFileSync(path.join(root, "books", "native", "cluster.json"), '{"port":54318}');
  const refused = await N.requestNativeCompanyDb({ installDir: root, root, companyDir: dir, companyId: "c1", platform: "win32", run: async () => ({ code: 1223 }) });
  assert.equal(refused.ok, false); assert.match(refused.error, /permission was not given[\s\S]*Nothing was created/);
  const noFile = await N.requestNativeCompanyDb({ installDir: root, root, companyDir: dir, companyId: "c1", platform: "win32", run: async () => ({ code: 0 }) });
  assert.equal(noFile.ok, false);
  assert.equal(fs.existsSync(dir), false);
});

test("CLI create-db: exit codes, never prints a password", async () => {
  const lines = [];
  assert.equal(await main(["create-db", "--root", "r", "--install", "i", "--company-dir", "r/books/companies/a", "--company", "a"], { log: (l) => lines.push(l), createDb: async () => ({ ok: true, database: "sjmr_c_a" }) }), EXIT.OK);
  assert.match(lines.at(-1), /OK create-db created sjmr_c_a/);
  assert.equal(await main(["create-db", "--root", "r", "--install", "i", "--company-dir", "r/books/companies/a", "--company", "a"], { log: (l) => lines.push(l), createDb: async () => { throw new Error("password authentication failed for user sjmr_maint password=xyz"); } }), EXIT.FAILED);
  assert.doesNotMatch(lines.at(-1), /xyz/);
});

// Real PostgreSQL 18 (SJMR_REAL_PG_ADMIN = superuser connection JSON, e.g. a disposable Docker postgres:18.6). Skipped otherwise.
const REAL = process.env.SJMR_REAL_PG_ADMIN ? JSON.parse(process.env.SJMR_REAL_PG_ADMIN) : null;
test("real cluster: create-db as sjmr_maint, then books-server creates and restores a company on native", { skip: !REAL && "SJMR_REAL_PG_ADMIN not set" }, async () => {
  const { default: pg } = await import("pg");
  const su = new pg.Client({ ...REAL, database: "postgres" }); await su.connect();
  const appPw = "a".repeat(32) + Date.now(), maintPw = "m".repeat(32) + Date.now();
  await su.query("do $$ begin if not exists (select 1 from pg_roles where rolname='sjmr_app') then create role sjmr_app login; end if; if not exists (select 1 from pg_roles where rolname='sjmr_maint') then create role sjmr_maint login createdb createrole; end if; end $$");
  await su.query(`alter role sjmr_app password '${appPw}'`); await su.query(`alter role sjmr_maint password '${maintPw}'`);
  await su.query("grant sjmr_app to sjmr_maint"); await su.query("grant connect on database postgres to sjmr_maint");
  await su.end();
  const root = tmp();
  const nd = path.join(root, "books", "native"); fs.mkdirSync(nd, { recursive: true });
  fs.writeFileSync(path.join(nd, "cluster.json"), JSON.stringify({ host: "127.0.0.1", port: REAL.port, user: "sjmr_app" }));
  fs.writeFileSync(path.join(nd, "app.pass"), appPw + "\n"); fs.writeFileSync(path.join(nd, "maint.pass"), maintPw + "\n");
  const inst = tmp(); fs.writeFileSync(path.join(inst, "database-engine.json"), '{"schema":1,"defaultEngine":"native","preview":true}');
  fs.mkdirSync(path.join(inst, "pgsql", "bin"), { recursive: true }); for (const b of ["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "pg_controldata", "pg_amcheck", "psql"]) fs.writeFileSync(path.join(inst, "pgsql", "bin", b), "");
  const saved = { ...process.env };
  process.env.SJMR_ENGINE_INSTALL_DIR = inst;
  delete process.env.SJMR_NATIVE_CONN; delete process.env.SJMR_NATIVE_ENGINE;
  const BS = await import("./books-server.mjs");
  const calls = [];
  // the elevated step body, run in-process here (on Windows it runs under UAC)
  BS.setNativeProvisionerForTests(async ({ root: r, companyDir, companyId }) => { calls.push(companyId); return N.createNativeCompany({ root: r, companyDir, companyId }); });
  try {
    BS.rememberLicense({ state: "active", canPost: true, maxClients: 0, maxCompanies: 0, modules: ["postgresEngine"], expiresAt: null, trialEndsAt: null, nextCheckAt: null, offlineUntil: null });
    process.env.SJMR_HOST_OPEN_TOKEN = "host-token-ncdb";
    await BS.initBooks(root);
    BS.rememberLicense({ state: "active", canPost: true, maxClients: 0, maxCompanies: 0, modules: ["postgresEngine"], expiresAt: null, trialEndsAt: null, nextCheckAt: null, offlineUntil: null });
    // first company (trial): setup "start" replaces the empty PGlite main books by a native database before anything is saved
    const res = () => ({ statusCode: 0, body: "", setHeader() {}, end(t) { this.body = t; } });
    const post = (body) => ({ method: "POST", headers: { "x-sjmr-host-token": "host-token-ncdb", "content-type": "application/json" }, socket: { remoteAddress: "127.0.0.1" }, on(ev, fn) { if (ev === "data") fn(Buffer.from(JSON.stringify(body))); if (ev === "end") fn(); return this; } });
    const r1 = res();
    await BS.handleBooksRequest(post({ action: "start", profile: { name: "Main Co", country: "AE" } }), r1, new URL("http://127.0.0.1/__desktop/first-company"), 18765);
    assert.equal(r1.statusCode, 200, r1.body);
    assert.deepEqual(calls, ["main"]);
    assert.match(JSON.parse(fs.readFileSync(path.join(root, "books", "storage.json"), "utf8")).native.database, /^sjmr_c_main_[0-9a-f]{6}$/);
    assert.equal((await BS.databaseStatus(root)).engine, "native");
    await BS.booksQuery("insert into settings (id, company_name, country_code, tax_regime) values ('company', 'Main Co', 'AE', 'AE')");
    BS.rememberLicense({ state: "active", canPost: true, maxClients: 0, maxCompanies: 0, modules: ["postgresEngine"], expiresAt: null, trialEndsAt: null, nextCheckAt: null, offlineUntil: null });
    const r2 = res();
    await BS.handleBooksRequest(post({ action: "finish" }), r2, new URL("http://127.0.0.1/__desktop/first-company"), 18765);
    assert.equal(r2.statusCode, 200, r2.body);
    const made = await BS.createCompany({ name: "New Native", country: "AE" }, null);
    assert.equal(calls.at(-1), made.id);
    const dir = path.join(root, "books", "companies", made.id);
    const d = JSON.parse(fs.readFileSync(path.join(dir, "storage.json"), "utf8"));
    assert.equal(d.engine, "native"); assert.equal(d.state, "native-live"); assert.match(d.native.database, new RegExp(`^sjmr_c_${made.id.replace(/-/g, "").slice(0, 48)}_[0-9a-f]{6}$`));
    const st = await BS.databaseStatus(root);
    assert.equal(st.engine, "native"); assert.equal(st.server.connected, true); assert.equal(st.server.database, d.native.database);
    const who = await BS.booksQuery("select current_user as u, current_database() as d");
    assert.equal(who[0].u, "sjmr_app"); assert.equal(who[0].d, d.native.database);
    await BS.booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C1', 'On native')");
    assert.equal((await BS.booksQuery("select name from customers where id = 'c1'"))[0].name, "On native");
    // a second run of create-db on the same company does nothing; a non-empty database is never reused for another company
    assert.equal((await N.createNativeCompany({ root, companyDir: dir, companyId: made.id })).already, true);
    const other = path.join(root, "books", "companies", "zz"); fs.mkdirSync(other, { recursive: true });
    await assert.rejects(N.createCompanyDatabase(N.readMaintConnection(root), d.native.database), /already holds books/);
    await BS.booksQuery("insert into settings (id, company_name, country_code, tax_regime) values ('company', 'New Native', 'AE', 'AE')");
    await BS.confirmCompany({ name: "New Native" });
    // restore of a backup into a new company (the demo company loader = the same importBooks as a .sjmr.bak restore)
    const demo = JSON.parse(fs.readFileSync(new URL("../public/demo/sjmr-demo-uae.json", import.meta.url), "utf8"));
    const dm = await BS.createDemoCompany({ country: "AE", file: demo }, null);
    const dd = JSON.parse(fs.readFileSync(path.join(root, "books", "companies", dm.id, "storage.json"), "utf8"));
    assert.equal(dd.engine, "native");
    assert.equal((await BS.databaseStatus(root)).server.database, dd.native.database);
    assert.equal(Number((await BS.booksQuery("select count(*)::int as n from invoices"))[0].n), demo.tables.invoices.length);
    // refused prompt: nothing registered, no folder left, no PGlite fallback
    const before = BS.readCompanyRegistry(root).companies.length;
    BS.setNativeProvisionerForTests(async () => ({ ok: false, code: "CREATE_DB_FAILED", error: "Windows administrator permission was not given. Nothing was created. Try again and choose Yes when Windows asks." }));
    await assert.rejects(BS.createCompany({ name: "Refused", country: "AE" }, null), /permission was not given/);
    assert.equal(BS.readCompanyRegistry(root).companies.length, before);
    assert.equal(fs.readdirSync(path.join(root, "books", "companies")).filter((n) => ![made.id, dm.id, "zz"].includes(n)).length, 0);
  } finally {
    BS.setNativeProvisionerForTests(null);
    await BS.closeBooks();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
