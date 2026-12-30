import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
import { checkAuditTables } from "../src/lib/auditor-check.ts";

const root = path.resolve(import.meta.dirname, "..");
function loader(overrides) {
  const cache = new Map();
  const load = file => {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} }; cache.set(file, mod);
    const source = ts.transpileModule(fs.readFileSync(file, "utf8"), { fileName: file.endsWith(".mjs") ? file + ".ts" : file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const require = name => {
      if (name in overrides) return overrides[name];
      if (name === "clsx") return { clsx: (...a) => a.flat().filter(Boolean).join(" "), default: (...a) => a.flat().filter(Boolean).join(" ") };
      if (name.startsWith("@noble/") || /backup-codec/.test(name)) return {};
      let next = name.startsWith("@/") ? path.join(root, "src", name.slice(2)) : name.startsWith(".") ? path.resolve(path.dirname(file), name) : null;
      if (!next) throw Error("Unexpected dependency " + name);
      if (!path.extname(next)) next += ".ts";
      return load(next);
    };
    vm.runInNewContext(source, { module: mod, exports: mod.exports, require, Date, console, setTimeout, clearTimeout }, { filename: file });
    return mod.exports;
  };
  return file => load(path.join(root, file));
}

async function fixture(t) {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`
    create table customers (id text primary key, name text, customer_code text, balance numeric);
    create table suppliers (id text primary key, name text, supplier_code text, balance numeric);
    create table vouchers (id text primary key, entry_no integer, voucher_date date, voucher_type text, ref_no text, narration text, source_type text, source_id text, status text, reversed_by text, reversal_of text);
    create table voucher_lines (id text primary key, voucher_id text, account_code text, debit numeric, credit numeric, party_type text, party_id text);
    create table accounts (id text primary key, code text, name text, type text);
    create table settings (id text primary key, fy_start text);
    create table tax_return_settlements (id text primary key, reference text, from_date date, to_date date, voided_at timestamptz);
    insert into settings values ('company','2024-01-01');
    insert into accounts values ('a1','2000','Accounts Receivable','ASSET'),('a2','5000','Accounts Payable','LIABILITY'),('a3','9004','Opening Balance Equity','EQUITY'),('a4','1001','Bank','ASSET');
    insert into customers values ('c1','Alpha LLC','C-1',1500),('c2','Beta','C-2',0.01);
    insert into suppliers values ('s1','Vendor One','S-1',800),('s2','Vendor Two','S-2',-200);
    insert into vouchers (id, entry_no, voucher_date) values ('v0', 1, '2024-02-01');
    insert into voucher_lines values ('l0a','v0','1001',10,0,null,null),('l0b','v0','9004',0,10,null,null);
  `);
  let role = "ADMIN", denied = new Set(); const audits = [], posted = [];
  const query = async (q, p = []) => (await db.query(q, p)).rows;
  const overrides = {};
  const load = loader(overrides);
  Object.assign(overrides, {
    "@/lib/local-fn": { createLocalFn: () => ({ middleware() { return this; }, validator() { return this; }, handler(h) { return (input) => h({ data: input?.data, context: { userId: "u1" } }); } }) },
    "@/lib/auth/middleware": { authMiddleware: {} },
    "@/lib/app-db": { appSql: async () => ({ query }), withTx: async (_sql, fn) => { await db.exec("begin"); try { const r = await fn(); await db.exec("commit"); return r; } catch (e) { await db.exec("rollback"); throw e; } }, asNum: v => Number(v ?? 0) || 0, asStr: v => (v == null ? "" : String(v)) },
    "@/lib/staff": {
      requireModule: async (_sql, _id, module, action) => { if (denied.has(`${module}:${action}`)) throw Error("Permission denied"); return { role, permissions: "{}" }; },
      writeAudit: async (_sql, _staff, entry) => { audits.push(entry); },
    },
    // Same effect as the real postJournalEntry on the tables the auditor reads: lines with party tags, and the stored party balance moved.
    "@/lib/journal": { postJournalEntry: async (_sql, opts) => {
      const id = `j${posted.length + 1}`; posted.push(opts);
      await query("insert into vouchers (id, entry_no, voucher_date, voucher_type, source_type) values ($1,$2,$3,$4,$5)", [id, 100 + posted.length, opts.date, opts.voucherType, opts.sourceType]);
      let n = 0;
      for (const l of opts.lines) {
        await query("insert into voucher_lines values ($1,$2,$3,$4,$5,$6,$7)", [`${id}-${n++}`, id, l.code, l.debit, l.credit, l.partyId ? l.partyType : null, l.partyId || null]);
        const net = l.debit - l.credit;
        if (l.code === "2000" && l.partyId) await query("update customers set balance = balance + $1 where id = $2", [net, l.partyId]);
        if (l.code === "5000" && l.partyId) await query("update suppliers set balance = balance + $1 where id = $2", [-net, l.partyId]);
      }
      return { id, entryNo: 100 + posted.length };
    } },
  });
  const api = load("src/lib/server/party-balance-fix.ts");
  const fix = data => api.fixPartyBalance({ data });
  const info = data => api.partyBalanceFixInfo({ data });
  const audit = async () => {
    const tables = {}; for (const n of ["customers", "suppliers", "vouchers", "voucher_lines", "accounts"]) tables[n] = (await query(`select * from ${n}`)).map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString().slice(0, 10) : v])));
    return checkAuditTables(tables, [{ name: "x", status: "checked", rows: 1, detail: "" }]).findings.filter(f => f.check === "Party balance review");
  };
  return { db, query, fix, info, audit, audits, posted, load, overrides, setRole(r) { role = r; }, deny(k) { denied.add(k); } };
}
const key = n => `test-key-${n}-000000`;

test("customer: posts Dr AR (party tagged) / Cr Opening Balance Equity, keeps the stored balance, and the auditor finding disappears", async t => {
  const f = await fixture(t);
  assert.ok((await f.audit()).some(x => x.id === "c1"));
  const i = await f.info({ side: "customer", partyId: "c1" });
  assert.equal(i.stored, 1500); assert.equal(i.tagged, 0); assert.equal(i.difference, 1500); assert.equal(i.date, "2024-02-01");
  const r = await f.fix({ key: key(1), side: "customer", partyId: "c1", action: "post", amount: 1500, date: "2024-02-01" });
  assert.equal(r.replayed, false);
  assert.deepEqual(JSON.parse(JSON.stringify(f.posted[0].lines.map(l => [l.code, l.debit, l.credit, l.partyType || "", l.partyId || ""]))), [["2000", 1500, 0, "customer", "c1"], ["9004", 0, 1500, "", ""]]);
  assert.equal(Number((await f.query("select balance from customers where id='c1'"))[0].balance), 1500);
  assert.ok(!(await f.audit()).some(x => x.id === "c1"));
  assert.equal(f.audits[0].action, "PARTY_OPENING_BALANCE_POSTED");
});

test("vendor: posts Dr Opening Balance Equity / Cr AP (party tagged); a negative amount reverses both sides", async t => {
  const f = await fixture(t);
  await f.fix({ key: key(2), side: "supplier", partyId: "s1", action: "post", amount: 800, date: "2024-02-01" });
  assert.deepEqual(JSON.parse(JSON.stringify(f.posted[0].lines.map(l => [l.code, l.debit, l.credit]))), [["9004", 800, 0], ["5000", 0, 800]]);
  await f.fix({ key: key(3), side: "supplier", partyId: "s2", action: "post", amount: -200, date: "2024-02-01" });
  assert.deepEqual(JSON.parse(JSON.stringify(f.posted[1].lines.map(l => [l.code, l.debit, l.credit]))), [["5000", 200, 0], ["9004", 0, 200]]);
  await f.fix({ key: key(4), side: "customer", partyId: "c1", action: "post", amount: -25.555, date: "2024-02-01" });
  assert.deepEqual(JSON.parse(JSON.stringify(f.posted[2].lines.map(l => [l.code, l.debit, l.credit]))), [["9004", 25.56, 0], ["2000", 0, 25.56]], "rounded to currency decimals, sides reversed");
  const left = await f.audit();
  assert.ok(!left.some(x => x.id === "s1" || x.id === "s2"));
});

test("tiny difference: clear stored balance with a reason, no journal; reason and admin are required; zero is refused", async t => {
  const f = await fixture(t);
  await assert.rejects(f.fix({ key: key(5), side: "customer", partyId: "c2", action: "clear", amount: 0.01, reason: "" }), /reason/);
  await assert.rejects(f.fix({ key: key(6), side: "customer", partyId: "c2", action: "post", amount: 0, date: "2024-02-01" }), /cannot be zero/);
  f.setRole("ACCOUNTANT");
  await assert.rejects(f.fix({ key: key(7), side: "customer", partyId: "c2", action: "clear", amount: 0.01, reason: "rounding" }), /Only Admin/);
  f.setRole("ADMIN");
  const r = await f.fix({ key: key(8), side: "customer", partyId: "c2", action: "clear", amount: 0.01, reason: "rounding from import" });
  assert.equal(r.newBalance, 0); assert.equal(f.posted.length, 0);
  assert.ok(!(await f.audit()).some(x => x.id === "c2"));
  assert.match(f.audits.at(-1).notes, /rounding from import/);
});

test("permission denied, closed period and future date change nothing", async t => {
  const f = await fixture(t);
  f.deny("journals:add");
  await assert.rejects(f.fix({ key: key(9), side: "customer", partyId: "c1", action: "post", amount: 1500, date: "2024-02-01" }), /Permission denied/);
  const g = await fixture(t); g.deny("customers:edit");
  await assert.rejects(g.fix({ key: key(10), side: "customer", partyId: "c1", action: "post", amount: 1500, date: "2024-02-01" }), /Permission denied/);
  await f.query("insert into tax_return_settlements values ('t1','VAT-Q1','2024-01-01','2024-03-31',null)");
  const h = await fixture(t);
  await h.query("insert into tax_return_settlements values ('t1','VAT-Q1','2024-01-01','2024-03-31',null)");
  await assert.rejects(h.fix({ key: key(11), side: "customer", partyId: "c1", action: "post", amount: 1500, date: "2024-02-01" }), /closed/);
  await assert.rejects(h.fix({ key: key(12), side: "customer", partyId: "c1", action: "post", amount: 1500, date: "2999-01-01" }), /no later than today/);
  assert.equal(f.posted.length + g.posted.length + h.posted.length, 0);
  assert.equal(Number((await h.query("select count(*) as n from vouchers"))[0].n), 1);
});

test("idempotency: the same key is applied once; a key reused for another change is refused; a missing key is refused", async t => {
  const f = await fixture(t);
  const req = { key: key(13), side: "customer", partyId: "c1", action: "post", amount: 1500, date: "2024-02-01" };
  await f.fix(req);
  const again = await f.fix(req);
  assert.equal(again.replayed, true); assert.equal(f.posted.length, 1); assert.equal(f.audits.length, 1);
  await assert.rejects(f.fix({ ...req, partyId: "c2" }), /another change/);
  await assert.rejects(f.fix({ ...req, key: "" }), /idempotency/);
});

test("wiring: actions are listed for the main PC and the Auditor screen offers the fix on Party balance review", () => {
  const manifest = fs.readFileSync(path.join(root, "desktop/server-fns-manifest.mjs"), "utf8");
  assert.match(manifest, /"party-balance-fix\.partyBalanceFixInfo"/); assert.match(manifest, /"party-balance-fix\.fixPartyBalance"/);
  const desk = fs.readFileSync(path.join(root, "src/components/auditor-desk.tsx"), "utf8");
  assert.match(desk, /f\.check === "Party balance review"[^\n]*Fix opening balance/);
  assert.match(desk, /onDone=\{message => \{ setFixing\(null\); setNotice\(message\); void run\(\); \}\}/);
});

// Document journals (invoice, receipt, ...) post their AR/AP line without party tags; the party comes from the source document.
async function addUntaggedInvoice(f) {
  await f.db.exec(`
    create table if not exists invoices (id text primary key, invoice_no text, customer_id text, total_amount numeric, balance numeric);
    create table if not exists receipts (id text primary key, receipt_no text, customer_id text, amount numeric);
    insert into customers values ('c3','Gamma','CH045',635);
    insert into invoices values ('i1','INV-1','c3',1000,635);
    insert into receipts values ('r1','RC-1','c3',365);
    insert into vouchers (id, entry_no, voucher_date, voucher_type, source_type, source_id) values ('vi', 2, '2024-03-01', 'SALES', 'Invoice', 'i1'), ('vr', 3, '2024-03-02', 'RECEIPT', 'Receipt', 'r1'),
      ('vold', 4, '2024-03-01', 'SALES', 'Invoice', 'i1');
    update vouchers set status = 'REVERSED', reversed_by = 'x' where id = 'vold';
    insert into voucher_lines values ('li1','vi','2000',1000,0,null,null),('li2','vi','4000',0,1000,null,null),
      ('lr1','vr','1001',365,0,null,null),('lr2','vr','2000',0,365,null,null),
      ('lo1','vold','2000',999,0,null,null),('lo2','vold','4000',0,999,null,null);
    alter table voucher_lines add column party_name text;
  `);
}
const auditWithDocs = async f => {
  const tables = {}; for (const n of ["customers", "suppliers", "vouchers", "voucher_lines", "accounts", "invoices", "receipts"]) tables[n] = (await f.query(`select * from ${n}`)).map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString().slice(0, 10) : v])));
  return checkAuditTables(tables, [{ name: "x", status: "checked", rows: 1, detail: "" }]).findings.filter(x => x.check === "Party balance review");
};

test("audit: untagged AR lines of live invoice/receipt journals count for the document's customer; reversed journals do not", async t => {
  const f = await fixture(t);
  await addUntaggedInvoice(f);
  assert.ok(!(await auditWithDocs(f)).some(x => x.id === "c3"), "1000 - 365 = 635 from document journals matches the stored balance");
  // Without the document tables the lines cannot be attributed and the review stays.
  assert.ok((await f.audit()).some(x => x.id === "c3"));
  // Tagged + untagged on the same party: tagged line counted once by its tag, no double count.
  await f.query("update voucher_lines set party_type='customer', party_id='c3' where id='li1'");
  assert.ok(!(await auditWithDocs(f)).some(x => x.id === "c3"));
});

test("repair: fills party tags on AR/AP lines of live document journals from the source document, never amounts; idempotent", async t => {
  const f = await fixture(t);
  await addUntaggedInvoice(f);
  const repair = loader({})("src/lib/party-attribution.ts").tagSourceDocumentPartyLines;
  const sql = { query: (q, p) => f.query(q, p) };
  const before = await f.query("select id, debit, credit, account_code from voucher_lines order by id");
  assert.equal(await repair(sql), 2);
  const rows = Object.fromEntries((await f.query("select id, party_type, party_id, party_name from voucher_lines")).map(r => [r.id, r]));
  assert.deepEqual([rows.li1.party_type, rows.li1.party_id, rows.li1.party_name], ["customer", "c3", "Gamma"]);
  assert.deepEqual([rows.lr2.party_type, rows.lr2.party_id], ["customer", "c3"]);
  assert.equal(rows.li2.party_id, null, "revenue line untouched");
  assert.equal(rows.lo1.party_id, null, "reversed journal untouched");
  assert.deepEqual(await f.query("select id, debit, credit, account_code from voucher_lines order by id"), before);
  assert.equal(Number((await f.query("select balance from customers where id='c3'"))[0].balance), 635);
  assert.equal(await repair(sql), 0, "second run changes nothing");
  assert.ok(!(await f.audit()).some(x => x.id === "c3"), "tagged now: even the tag-only audit agrees");
});

test("fix dialog: posting an opening journal is refused when document journals already match the stored balance", async t => {
  const f = await fixture(t);
  await addUntaggedInvoice(f);
  const i = await f.info({ side: "customer", partyId: "c3" });
  assert.equal(i.stored, 635); assert.equal(i.tagged, 0); assert.equal(i.documented, 635); assert.equal(i.journal, 635);
  assert.equal(i.difference, 0); assert.equal(i.postAllowed, false);
  await assert.rejects(f.fix({ key: key(20), side: "customer", partyId: "c3", action: "post", amount: 635, date: "2024-02-01" }), /already match/);
  assert.equal(f.posted.length, 0);
  assert.equal((await f.info({ side: "customer", partyId: "c1" })).postAllowed, true);
  const dialog = fs.readFileSync(path.join(root, "src/components/party-balance-fix-dialog.tsx"), "utf8");
  assert.match(dialog, /\{postOffered \? <label/);
});

test("reversing a document journal never moves the stored party balance, even after its lines are tagged", () => {
  const journal = fs.readFileSync(path.join(root, "src/lib/journal.ts"), "utf8");
  assert.match(journal, /if \(!\(opts\.reversalOf && isDocumentSource\(opts\.sourceType\)\)\) await applyPartyBalance\(sql, line, 1\);/);
});


test("correction history schema upgrades older books idempotently and matches migration 0079", async t => {
  const f = await fixture(t), sql = { query: f.query };
  const schema = f.load("desktop/feature-schema.mjs");
  assert.equal((await f.query("select to_regclass('party_balance_fixes') as t"))[0].t, null);
  await schema.ensurePartyBalanceFixTables(sql);
  await f.db.exec(fs.readFileSync(path.join(root, "migrations/0079_party_balance_fixes.sql"), "utf8"));
  await f.fix({ key: key(30), side: "customer", partyId: "c2", action: "clear", amount: 0.01, reason: "verified import rounding" });
  await schema.ensurePartyBalanceFixTables(sql);
  await f.db.exec(fs.readFileSync(path.join(root, "migrations/0079_party_balance_fixes.sql"), "utf8"));
  assert.equal((await f.query("select count(*)::int as n from party_balance_fixes"))[0].n, 1);
  const runtimeColumns = await f.query("select column_name, data_type, is_nullable from information_schema.columns where table_name='party_balance_fixes' order by ordinal_position");
  await f.query("drop table party_balance_fixes");
  await f.db.exec(fs.readFileSync(path.join(root, "migrations/0079_party_balance_fixes.sql"), "utf8"));
  assert.deepEqual(await f.query("select column_name, data_type, is_nullable from information_schema.columns where table_name='party_balance_fixes' order by ordinal_position"), runtimeColumns);
  assert.equal(f.posted.length, 0, "schema readiness does not post any journal");
});

test("real backup/restore keeps correction replay keys and clearing removes history before journals, while old backups remain readable", async t => {
  const f = await fixture(t), sql = { query: f.query };
  const request = { key: key(31), side: "customer", partyId: "c1", action: "post", amount: 1500, date: "2024-02-01" };
  const result = await f.fix(request);
  const classification = f.load("src/lib/data-class.ts");
  assert.ok(classification.BACKUP_TABLES.includes("party_balance_fixes"));
  // Other module tables are empty fixtures. The party, journal and correction rows below are real exported/restored data.
  for (const name of classification.BACKUP_TABLES) await f.query(`create table if not exists ${name} (id text primary key)`);
  const schema = f.load("desktop/feature-schema.mjs");
  f.overrides["../../desktop/feature-schema.mjs"] = { ensureFeatureTables: () => schema.ensurePartyBalanceFixTables(sql) };
  f.overrides["@/lib/local-db"] = {};
  f.overrides["@/lib/tax/profile"] = { readCompanyProfile: async () => ({ countryCode: "AE", regime: "AE" }), profileFromSettings: () => ({ countryCode: "AE", regime: "AE" }) };
  const backup = f.load("src/lib/local-backup.ts");
  const file = await backup.exportBooksFrom(sql);
  assert.equal(file.tables.party_balance_fixes[0].id, request.key);
  assert.equal(file.tables.party_balance_fixes[0].journal_id, result.journalId);
  await backup.restoreBooksTables(sql, file, { expect: { code: "AE", regime: "AE" } });
  const replay = await f.fix(request);
  assert.equal(replay.replayed, true); assert.equal(replay.journalId, result.journalId); assert.equal(f.posted.length, 1);
  const plan = classification.clearPlan(classification.BACKUP_TABLES);
  assert.equal(plan.unknown.length, 0);
  assert.ok(plan.deleteOrder.indexOf("party_balance_fixes") < plan.deleteOrder.indexOf("vouchers"));
  await backup.deleteTablesIfPresent(sql, plan.deleteOrder);
  assert.equal((await f.query("select count(*)::int as n from party_balance_fixes"))[0].n, 0);
  assert.equal((await f.query("select count(*)::int as n from vouchers"))[0].n, 0);
  assert.equal((await f.query("select count(*)::int as n from customers"))[0].n, 2);
  const legacy = { ...file, tables: { ...file.tables } }; delete legacy.tables.party_balance_fixes;
  await assert.rejects(() => backup.restoreBooksTables(sql, legacy, { expect: { code: "AE", regime: "AE" } }), /party_balance_fixes.*missing|incomplete/);
  delete legacy.table_manifest;
  await backup.restoreBooksTables(sql, legacy, { expect: { code: "AE", regime: "AE" } });
  assert.equal((await f.query("select count(*)::int as n from party_balance_fixes"))[0].n, 0);
  assert.equal(Number((await f.query("select balance from customers where id='c1'"))[0].balance), 1500);
  assert.equal((await backup.exportBooksFrom(sql)).tables.party_balance_fixes.length, 0);
});

test("normal feature readiness creates correction history in old core books before any repair is used", async t => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(fs.readFileSync(path.join(root, "migrations/0002_schema.sql"), "utf8"));
  const sql = { query: async (text, params = []) => (await db.query(text, params)).rows };
  const schema = loader({})("desktop/feature-schema.mjs");
  await schema.ensureFeatureTables(sql);
  assert.ok((await sql.query("select to_regclass('party_balance_fixes') as t"))[0].t);
  assert.equal((await sql.query("select count(*)::int as n from vouchers"))[0].n, 0);
  await sql.query("insert into party_balance_fixes (id,party_type,party_id,action,amount) values ('keep','customer','legacy','clear',0.01)");
  await schema.ensureFeatureTables(sql);
  assert.equal((await sql.query("select count(*)::int as n from party_balance_fixes"))[0].n, 1);
});
