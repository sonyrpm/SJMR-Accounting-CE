import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { booksQuery, booksStatus, closeBooks, handleBooksRequest, initBooks, readCompanyRegistry, rememberLicense } from "../desktop/books-server.mjs";
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const token = "first-company-test-host";
const host = { "x-sjmr-host-token": token };
const permit = (canPost, modules = null) => rememberLicense({ state: canPost ? "active" : "none", canPost, maxClients: 0, maxCompanies: 1, modules });
function rootFor(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-first-company-"));
  fs.symlinkSync(path.join(repo, "migrations"), path.join(root, "migrations"), "dir");
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(root, "node_modules"), "dir");
  fs.mkdirSync(path.join(root, "books"), { recursive: true });
  process.env.SJMR_HOST_OPEN_TOKEN = token;
  t.after(async () => { await closeBooks(); fs.rmSync(root, { recursive: true, force: true }); });
  return root;
}
async function call(body, headers = host, ip = "127.0.0.1", method = "POST") {
  const req = { method, headers, socket: { remoteAddress: ip }, on(event, fn) { if (event === "data" && method === "POST") fn(Buffer.from(JSON.stringify(body))); if (event === "end") fn(); } };
  const res = { statusCode: 0, body: "", setHeader() {}, end(text) { this.body = String(text || ""); } };
  await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/first-company"), 18765);
  return { status: res.statusCode, json: JSON.parse(res.body || "{}") };
}

test("fresh installation asks for company setup, persists a chosen country across restart, then completes once", async t => {
  const root = rootFor(t); permit(true); await initBooks(root); permit(true);
  assert.equal((await booksStatus()).firstSetupRequired, true);
  assert.equal((await booksStatus()).hasCompany, false);
  assert.equal((await call({ action: "start", profile: { name: "India books", country: "IN", address: "Saved address" } })).status, 200);
  await closeBooks(); await initBooks(root); permit(true);
  assert.equal(readCompanyRegistry(root), null, "no automatic UAE company is registered on restart");
  const saved = await call(null, host, "127.0.0.1", "GET");
  assert.equal(saved.json.draft.country, "IN"); assert.equal(saved.json.draft.address, "Saved address");
  // The profile writer's persisted row must agree with the recorded country before registration.
  assert.equal((await call({ action: "finish" })).status, 400);
  await booksQuery("insert into settings (id,company_name,country_code,tax_regime,currency) values ('company','India books','IN','IN','INR')");
  assert.equal((await call({ action: "start", profile: { name: "Wrong", country: "AE" } })).status, 400);
  await booksQuery("insert into staff_users(id,user_id,username,name,role,is_active) values('a','a','admin','Administrator','ADMIN',true)");
  assert.equal((await call({ action: "finish", adminPassword: "test-password", hiSecPin: "123456" })).status, 200);
  const reg = readCompanyRegistry(root);
  assert.equal(reg.companies.length, 1); assert.equal(reg.companies[0].country, "IN"); assert.equal(reg.companies[0].name, "India books");
  assert.equal((await booksStatus()).firstSetupRequired, false);
  assert.equal((await call({ action: "start", profile: { name: "Overwrite", country: "AE" } })).status, 400);
  await closeBooks(); await initBooks(root); permit(true);
  assert.equal((await booksStatus()).firstSetupRequired, false);
  assert.equal((await booksQuery("select count(*)::int as n from vouchers"))[0].n, 0);
});

test("upgrade without a new-install marker keeps existing company, country and transactions", async t => {
  const root = rootFor(t); permit(true); await initBooks(root); permit(true);
  await booksQuery("insert into settings (id,company_name,country_code,tax_regime,currency) values ('company','Existing','AE','AE','USD')");
  await booksQuery("insert into customers (id,customer_code,name) values ('kept','C1','Existing customer')");
  await closeBooks(); fs.unlinkSync(path.join(root, "books", "first-company.json")); await initBooks(root); permit(true);
  assert.equal((await booksStatus()).firstSetupRequired, false);
  assert.equal(readCompanyRegistry(root).companies[0].name, "Existing");
  assert.equal((await call({ action: "start", profile: { name: "Overwrite", country: "IN" } })).status, 400);
  assert.equal((await booksQuery("select currency from settings"))[0].currency, "USD");
  assert.equal((await booksQuery("select name from customers"))[0].name, "Existing customer");
});

test("setup refuses untrusted main-PC calls, clients, remote callers, invalid countries and licence read-only", async t => {
  const root = rootFor(t); permit(true); await initBooks(root); permit(true);
  const body = { action: "start", profile: { name: "New", country: "AE" } };
  assert.equal((await call(body, {})).status, 403);
  assert.equal((await call(body, host, "192.0.2.1")).status, 403);
  assert.equal((await call(body, { "x-sjmr-net-session": "staff" })).status, 403);
  assert.equal((await call(body, { "x-sjmr-superadmin-session": "remote-proof" }, "192.0.2.2")).status, 403);
  permit(false); assert.equal((await call(body)).status, 403);
  permit(true);
  for (const country of ["", "ZZ"]) assert.equal((await call({ action: "start", profile: { name: "New", country } })).status, 400);
  assert.equal((await booksStatus()).hasCompany, false);
});

test("unfinished setup cannot replace any subsequently restored customer data", async t => {
  const root = rootFor(t); permit(true); await initBooks(root); permit(true);
  await booksQuery("insert into customers (id,customer_code,name) values ('kept','C1','Restored customer')");
  assert.equal((await call({ action: "start", profile: { name: "New", country: "AE" } })).status, 400);
  assert.equal((await booksQuery("select name from customers"))[0].name, "Restored customer");
});

// Run the production profile writer against real books, including the country's real chart and defaults.
async function profileWriter(profile) {
  const { default: ts } = await import("typescript");
  const { default: vm } = await import("node:vm");
  const { webcrypto } = await import("node:crypto");
  const sql = { query: (text, params) => booksQuery(text, params) };
  const store = { getItem: () => null, setItem() {}, removeItem() {} };
  const window = { sjmrOffice: { hostPdfToken: async () => token }, sessionStorage: store, localStorage: store };
  const overrides = {
    "../../desktop/backup-codec.mjs": await import("../desktop/backup-codec.mjs"),
    "@/lib/lan-sql": { lanSql: () => sql, isLanSql: () => true },
    "@/lib/local-auth": { netSessionId: () => "" },
    "@/lib/local-db": {},
    "@/lib/auth/middleware": { authMiddleware: {} },
    "@/lib/server/income-accounts": { ensureOperatingRevenue: async () => {} },
    "@/lib/app-db": { asNum: value => Number(value || 0), asStr: value => String(value ?? "") },
  };
  const cache = new Map();
  const load = file => {
    file = path.resolve(file); if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} }; cache.set(file, mod);
    const text = ts.transpileModule(fs.readFileSync(file, "utf8"), { fileName: file.endsWith(".mjs") ? file + ".ts" : file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const require = name => {
      if (name in overrides) return overrides[name];
      let next = name.startsWith("@/") ? path.join(repo, "src", name.slice(2)) : path.resolve(path.dirname(file), name);
      if (!path.extname(next)) next += ".ts";
      return load(next);
    };
    const fetch = async (url, init) => {
      assert.equal(url, "/__desktop/first-company");
      const result = await call(JSON.parse(init.body), init.headers);
      return new Response(JSON.stringify(result.json), { status: result.status });
    };
    vm.runInNewContext(text, { module: mod, exports: mod.exports, require, console, window, fetch, crypto: webcrypto, TextEncoder, TextDecoder, btoa, atob, Intl, URL, setTimeout, clearTimeout }, { filename: file });
    return mod.exports;
  };
  await load(path.join(repo, "src/lib/companies.ts")).finishFirstCompany(profile, { adminPassword: "test-password", hiSecPin: "123456" });
  return { load, sql };
}

test("the actual first-company writer creates UAE books with optional registration and the selected defaults", async t => {
  const root = rootFor(t); await initBooks(root); permit(true);
  await profileWriter({ name: "First UAE business", country: "AE", trn: "", fyStart: "2026-01-01", email: "office@example.test", invoiceDecimals: "3" });
  const row = (await booksQuery("select * from settings where id='company'"))[0];
  assert.equal(row.country_code, "AE"); assert.equal(row.tax_regime, "AE"); assert.equal(row.currency, "AED");
  assert.equal(row.company_name, "First UAE business"); assert.equal(row.invoice_decimals, 3); assert.equal(row.fy_start, "2026-01-01");
  assert.equal((await booksQuery("select count(*)::int as n from staff_users where username='admin'"))[0].n, 1);
  assert.equal((await booksQuery("select count(*)::int as n from vouchers"))[0].n, 0);
  assert.equal((await booksStatus()).firstSetupRequired, false);
  assert.equal(readCompanyRegistry(root).companies.length, 1);
});

test("the actual first-company writer seeds India books without locking the country to UAE", async t => {
  const root = rootFor(t); await initBooks(root); permit(true);
  await profileWriter({ name: "First India business", country: "IN", stateCode: "27" });
  const row = (await booksQuery("select * from settings where id='company'"))[0];
  assert.equal(row.country_code, "IN"); assert.equal(row.tax_regime, "IN"); assert.equal(row.currency, "INR");
  assert.equal(row.state_code, "27"); assert.equal(row.invoice_lang, "en");
  assert.equal(readCompanyRegistry(root).companies[0].country, "IN");
  assert.equal((await booksQuery("select count(*)::int as n from customers"))[0].n, 0);
});


test("company data restored before starting setup retains the existing opening behavior", async t => {
  const root = rootFor(t); await initBooks(root); permit(true);
  await booksQuery("insert into settings (id,company_name,country_code,tax_regime,currency) values ('company','Restored','IN','IN','INR')");
  await booksQuery("insert into customers (id,customer_code,name) values ('kept','C1','Restored customer')");
  await closeBooks(); await initBooks(root); permit(true);
  assert.equal((await booksStatus()).firstSetupRequired, false);
  assert.equal(readCompanyRegistry(root).companies[0].country, "IN");
  assert.equal((await booksQuery("select name from customers"))[0].name, "Restored customer");
});


let normalLoginBundle;
let normalLoginBundleDir;
after(() => { if (normalLoginBundleDir) fs.rmSync(normalLoginBundleDir, { recursive: true, force: true }); });
async function prepareAsNormalLogin(t, sql) {
  if (!normalLoginBundle) {
    const { buildServerFns } = await import("./build-server-fns.mjs");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-ready-backup-"));
    normalLoginBundleDir = dir;
    await buildServerFns({ outDir: dir });
    normalLoginBundle = await import(pathToFileURL(path.join(dir, "server-fns.mjs")).href);
  }
  const previous = globalThis.__sjmrRequestSql;
  sql.lanBooks = true;
  globalThis.__sjmrRequestSql = () => sql;
  try { await normalLoginBundle.runRegisteredFn("books-admin.booksReady", undefined, ""); }
  finally { globalThis.__sjmrRequestSql = previous; }
}

for (const country of ["AE", "IN"]) test(`first-install restore preserves the real ${country} backup, users, journals and country`, async t => {
  const source = rootFor(t); await initBooks(source); permit(true);
  const api = await profileWriter({ name: `${country} restored company`, country });
  await prepareAsNormalLogin(t, api.sql);
  const password = api.load(path.join(repo, "src/lib/password.ts"));
  const hash = await password.hashPassword("restore-test-password");
  await booksQuery("update staff_users set password_hash=$1 where username='admin'", [hash]);
  await booksQuery("insert into customers (id,customer_code,name,balance) values ('kept','C1','Kept customer',123.45)");
  await booksQuery("insert into vouchers (id,entry_no,voucher_date,narration) values ('saved-jv',17,'2024-02-01','Restored journal')");
  await booksQuery("insert into voucher_lines (id,voucher_id,account_code,account_name,debit,credit) values ('d','saved-jv','1001','Bank',123.45,0),('c','saved-jv','1002','Cash',0,123.45)");
  await api.load(path.join(repo, "src/lib/books-repair.ts")).ensureLedgerSchema(api.sql);
  await api.load(path.join(repo, "src/lib/stock.ts")).ensureStockSchema(api.sql);
  await booksQuery("update settings set stock_method_at='2024-02-01T10:00:00Z',stock_method_by='Saved administrator' where id='company'");
  await booksQuery("update accounts set account_kind='bank',bank_name='Restored Bank',bank_no='Account 123',bank_iban='Saved IBAN',bank_swift='Saved SWIFT',report_group='Cash and banks',asset_ref='Saved reference',fa_qty=2,fa_rate=3.25,fa_asof='2024-01-01' where code='1001'");
  await booksQuery("insert into suppliers (id,supplier_code,name,city,mobile,place_of_supply_id) values ('saved-supplier','S1','Saved supplier','Saved city','Saved mobile','saved-place')");
  await booksQuery("insert into invoices (id,invoice_no,customer_id,invoice_date,po_no) values ('saved-invoice','INV-SAVED','kept','2024-02-01','PO-SAVED')");
  await booksQuery("insert into cloud_backup_log (id,local_backup_id,status) values ('cloud-history','local-history','Uploaded')");
  const snapshot = await api.load(path.join(repo, "src/lib/local-backup.ts")).exportBooksFrom(api.sql);
  const readyColumns = await booksQuery("select table_name,column_name,data_type,is_nullable,column_default from information_schema.columns where table_schema='public'");
  await closeBooks();
  const target = rootFor(t); await initBooks(target); permit(true);
  const gaps = [];
  for (const [table, rows] of Object.entries(snapshot.tables)) {
    if (!rows.length) continue;
    const columns = new Set((await booksQuery("select column_name from information_schema.columns where table_schema='public' and table_name=$1", [table])).map(r => r.column_name));
    const missing = [...new Set(rows.flatMap(row => Object.keys(row)))].filter(column => !columns.has(column));
    if (missing.length) gaps.push({ table, missing });
  }
  const coldColumns = new Set((await booksQuery("select table_name,column_name from information_schema.columns where table_schema='public'")).map(row => `${row.table_name}.${row.column_name}`));
  const schemaGaps = readyColumns.filter(row => row.table_name in snapshot.tables && !coldColumns.has(`${row.table_name}.${row.column_name}`));
  assert.deepEqual(schemaGaps, [], "cold restore must support all normal-login backup fields, including currently empty modules");
  assert.deepEqual(gaps, [], "first restore must preserve every populated backup column after normal login readiness");
  await api.load(path.join(repo, "src/lib/companies.ts")).restoreFirstCompanyBackup(snapshot);
  assert.equal((await booksStatus()).firstSetupRequired, false);
  assert.equal((await booksQuery("select count(*)::int as n from item_units"))[0].n, snapshot.tables.item_units.length);
  assert.ok(snapshot.tables.item_units.length > 0, "real item unit rows exist in the source backup");
  assert.equal(readCompanyRegistry(target).companies.length, 1);
  assert.equal(readCompanyRegistry(target).companies[0].country, country);
  assert.equal((await booksQuery("select country_code from settings"))[0].country_code, country);
  assert.equal((await booksQuery("select balance from customers where id='kept'"))[0].balance, 123.45);
  const restoredHash = (await booksQuery("select password_hash from staff_users where username='admin'"))[0].password_hash;
  assert.equal(restoredHash, hash);
  assert.equal((await booksQuery("select stock_method_by from settings"))[0].stock_method_by, "Saved administrator");
  assert.equal((await booksQuery("select books_ready_version from settings"))[0].books_ready_version, snapshot.tables.settings[0].books_ready_version);
  assert.ok(snapshot.tables.settings[0].books_ready_version > 0, "backup was taken after real normal-login readiness");
  const bank = (await booksQuery("select bank_name,bank_no,bank_iban,bank_swift,account_kind,report_group,asset_ref,fa_qty,fa_rate from accounts where code='1001'"))[0];
  assert.equal(bank.bank_name, "Restored Bank"); assert.equal(bank.bank_no, "Account 123"); assert.equal(bank.bank_iban, "Saved IBAN"); assert.equal(bank.bank_swift, "Saved SWIFT");
  assert.equal(bank.account_kind, "bank"); assert.equal(bank.report_group, "Cash and banks"); assert.equal(bank.asset_ref, "Saved reference"); assert.equal(bank.fa_qty, 2); assert.equal(bank.fa_rate, 3.25);
  const supplier = (await booksQuery("select city,mobile,place_of_supply_id from suppliers where id='saved-supplier'"))[0];
  assert.equal(supplier.city, "Saved city"); assert.equal(supplier.mobile, "Saved mobile"); assert.equal(supplier.place_of_supply_id, "saved-place");
  assert.equal((await booksQuery("select po_no from invoices where id='saved-invoice'"))[0].po_no, "PO-SAVED");
  assert.equal((await booksQuery("select hi_sec_pin from settings"))[0].hi_sec_pin, snapshot.tables.settings[0].hi_sec_pin);
  assert.equal((await booksQuery("select stock_valuation_method from settings"))[0].stock_valuation_method, snapshot.tables.settings[0].stock_valuation_method);
  assert.equal((await booksQuery("select status from cloud_backup_log where id='cloud-history'"))[0].status, "Uploaded");
  assert.equal(await password.verifyPassword("restore-test-password", restoredHash), true);
  const totals = (await booksQuery("select sum(debit) as dr,sum(credit) as cr from voucher_lines"))[0];
  assert.equal(totals.dr, 123.45); assert.equal(totals.cr, 123.45);
  assert.equal((await booksQuery("select count(*)::int as n from vouchers"))[0].n, 1);
  assert.equal((await call({ action: "restore", backup: snapshot })).status, 400, "never restore twice into populated books");
  await closeBooks(); await initBooks(target); permit(true);
  assert.equal((await booksStatus()).firstSetupRequired, false);
  assert.equal((await booksQuery("select narration from vouchers where id='saved-jv'"))[0].narration, "Restored journal");
});

const legacyBackup = () => ({ app: "sjmr-accounting", version: 1, tables: { settings: [{ id: "company", company_name: "Legacy restored" }] } });

test("legacy first-install backups inherit the existing default country rule", async t => {
  const root = rootFor(t); await initBooks(root); permit(true);
  assert.equal((await call({ action: "restore", backup: legacyBackup() })).status, 200);
  assert.equal(readCompanyRegistry(root).companies[0].country, "AE");
  assert.equal((await booksQuery("select country_code,tax_regime from settings"))[0].tax_regime, "AE");
});

test("invalid, unsupported, mixed-country and broken backups leave first-install books unchanged", async t => {
  const root = rootFor(t); await initBooks(root); permit(true);
  const invalid = [null, { tables: {} }, { ...legacyBackup(), app: "other-app" }, { ...legacyBackup(), tables: {} },
    { ...legacyBackup(), country_code: "ZZ", tax_regime: "ZZ" },
    { ...legacyBackup(), country_code: "IN", tax_regime: "IN" },
    { ...legacyBackup(), tables: { ...legacyBackup().tables, invoices: "bad" } },
    { ...legacyBackup(), tables: { ...legacyBackup().tables, newer_table: [{ id: "unknown" }] } },
    { ...legacyBackup(), tables: { ...legacyBackup().tables, customers: [{ id: "bad" }] } },
    { ...legacyBackup(), tables: { settings: [{ ...legacyBackup().tables.settings[0], unknown_setting: "keep me" }] } },
  ];
  for (const backup of invalid) {
    const result = await call({ action: "restore", backup });
    assert.equal(result.status, 400, JSON.stringify(result.json));
    assert.equal((await booksStatus()).hasCompany, false);
    assert.equal((await booksStatus()).firstSetupRequired, true);
    assert.equal((await booksQuery("select count(*)::int as n from customers"))[0].n, 0);
  }
});

test("first-install restore retains host trust, licence write access and no-existing-company guards", async t => {
  const root = rootFor(t); await initBooks(root); permit(true);
  const body = { action: "restore", backup: legacyBackup() };
  assert.equal((await call(body, {})).status, 403);
  assert.equal((await call(body, host, "192.0.2.1")).status, 403);
  assert.equal((await call(body, { "x-sjmr-net-session": "staff" })).status, 403);
  assert.equal((await call(body, { "x-sjmr-superadmin-session": "remote-proof" }, "192.0.2.2")).status, 403);
  permit(false); assert.equal((await call(body)).status, 403); permit(true);
  await booksQuery("insert into settings (id,company_name) values ('company','Keep existing')");
  assert.equal((await call(body)).status, 400);
  assert.equal((await booksQuery("select company_name from settings"))[0].company_name, "Keep existing");
});

test("first-company backup requests use the established backup size limit", async () => {
  const { bodyLimitFor, BODY_BACKUP } = await import("../desktop/server-gate.mjs");
  assert.equal(bodyLimitFor("/__desktop/first-company"), BODY_BACKUP);
});

test("first-launch backup review reads plain and encrypted files without changing books", async t => {
  const root = rootFor(t); await initBooks(root); permit(true);
  const api = await profileWriter({ name: "Preview source", country: "AE" });
  const companies = api.load(path.join(repo, "src/lib/companies.ts"));
  const crypto = api.load(path.join(repo, "src/lib/db-manage.ts"));
  const file = text => ({ text: async () => text });
  const plain = JSON.stringify(legacyBackup());
  const encrypted = await crypto.encryptBooksJson(plain, "backup-test-password");
  const codec = await import("../desktop/backup-codec.mjs");
  const automatic = await codec.encodeBooksBackup(legacyBackup());
  assert.equal((await companies.readFirstCompanyBackup(file(automatic), "")).name, "Legacy restored");
  const normal = await companies.readFirstCompanyBackup(file(plain), "");
  assert.equal(normal.name, "Legacy restored"); assert.equal(normal.country.code, "AE");
  const opened = await companies.readFirstCompanyBackup(file(encrypted), "backup-test-password");
  assert.equal(opened.name, "Legacy restored");
  await assert.rejects(() => companies.readFirstCompanyBackup(file(encrypted), "wrong-password"), /Wrong restore password/);
  await assert.rejects(() => companies.readFirstCompanyBackup(file("not a backup"), ""), /Backup file is not valid/);
  assert.equal((await booksQuery("select company_name from settings"))[0].company_name, "Preview source");
});


test("initial-restore runtime schema and migration are idempotent and keep existing company values", async t => {
  const root = rootFor(t); await initBooks(root); permit(true);
  const api = await profileWriter({ name: "Keep settings", country: "IN" });
  await booksQuery("insert into customers (id,customer_code,name,balance) values ('keep','C1','Kept',25)");
  const drop = async () => {
    for (const column of ["hi_sec_pin", "stock_valuation_method", "ui_calc_enabled", "ui_calc_size", "invoice_table_header_text", "cheque_layout_rev"]) await booksQuery(`alter table settings drop column ${column}`);
    await booksQuery("drop table cloud_backup_log");
  };
  const shape = () => booksQuery("select table_name,column_name,data_type,is_nullable,column_default from information_schema.columns where table_schema='public' and (table_name='cloud_backup_log' or (table_name='settings' and column_name in ('hi_sec_pin','stock_valuation_method','ui_calc_enabled','ui_calc_size','invoice_table_header_text','cheque_layout_rev'))) order by table_name,ordinal_position");
  await drop();
  const schema = api.load(path.join(repo, "desktop/feature-schema.mjs"));
  await schema.ensureInitialRestoreSchema(api.sql); await schema.ensureInitialRestoreSchema(api.sql);
  const runtime = await shape();
  await drop();
  const migration = fs.readFileSync(path.join(repo, "migrations/0080_initial_restore_readiness.sql"), "utf8");
  for (let pass = 0; pass < 2; pass++) for (const stmt of migration.split(";").filter(s => s.trim())) await booksQuery(stmt);
  assert.deepEqual(await shape(), runtime);
  assert.equal((await booksQuery("select company_name,country_code from settings"))[0].company_name, "Keep settings");
  assert.equal((await booksQuery("select country_code from settings"))[0].country_code, "IN");
  assert.equal((await booksQuery("select balance from customers where id='keep'"))[0].balance, 25);
  assert.equal((await booksQuery("select count(*)::int as n from vouchers"))[0].n, 0);
});


test("normal-login restore fields have matching additive migration/runtime definitions and preserve saved values", async t => {
  const root = rootFor(t); await initBooks(root); permit(true);
  const api = await profileWriter({ name: "Keep existing readiness", country: "AE" });
  const migration = fs.readFileSync(path.join(repo, "migrations/0081_normal_login_restore_fields.sql"), "utf8");
  const statements = migration.split(";").filter(s => s.trim());
  const fields = statements.map(s => /alter table (\w+) add column if not exists (\w+)/.exec(s)).filter(Boolean).map(m => ({ table: m[1], column: m[2] }));
  const drop = async () => { for (const f of fields) await booksQuery(`alter table ${f.table} drop column ${f.column}`); };
  const shape = async () => {
    const result = [];
    for (const f of fields) result.push((await booksQuery("select table_name,column_name,data_type,is_nullable,column_default from information_schema.columns where table_schema='public' and table_name=$1 and column_name=$2", [f.table, f.column]))[0]);
    return result;
  };
  await drop();
  const schema = api.load(path.join(repo, "desktop/feature-schema.mjs"));
  await schema.ensureInitialRestoreSchema(api.sql); const runtime = await shape();
  await drop();
  for (let i = 0; i < 2; i++) for (const statement of statements) await booksQuery(statement);
  assert.deepEqual(await shape(), runtime);
  await booksQuery("update settings set books_ready_version=24 where id='company'");
  await booksQuery("update accounts set bank_name='Keep bank' where code='1001'");
  await schema.ensureInitialRestoreSchema(api.sql);
  assert.equal((await booksQuery("select books_ready_version from settings"))[0].books_ready_version, 24);
  assert.equal((await booksQuery("select bank_name from accounts where code='1001'"))[0].bank_name, "Keep bank");
  assert.equal((await booksQuery("select count(*)::int as n from vouchers"))[0].n, 0);
});


test("the desktop restore table plan matches the application backup plan", async t => {
  const root = rootFor(t); await initBooks(root); permit(true);
  const api = await profileWriter({ name: "Table parity", country: "AE" });
  const appTables = api.load(path.join(repo, "src/lib/data-class.ts")).BACKUP_TABLES;
  const source = fs.readFileSync(path.join(repo, "desktop/books-server.mjs"), "utf8");
  const list = source.split("const TABLES = [")[1].split("];", 1)[0];
  const desktopTables = [...list.matchAll(/"([a-z_]+)"/g)].map(m => m[1]);
  assert.deepEqual([...desktopTables].sort(), [...appTables].sort());
  assert.ok(desktopTables.indexOf("items") < desktopTables.indexOf("item_units"));
});

test("Free setup does not offer database installation", async t => {
  const root = rootFor(t); permit(true); await initBooks(root); permit(true);
  for (const pgAction of ["status", "install"]) assert.equal((await call({ action: "pg-package", pgAction })).status, 400);
});
