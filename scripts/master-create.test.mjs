import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import * as partyDetails from "../src/lib/party-details.ts";
import * as partyCode from "../src/lib/party-code.ts";
import * as partyTreatment from "../src/lib/tax/party-treatment.ts";
import * as paymentTerms from "../src/lib/payment-terms.ts";
import * as docOpen from "../src/lib/doc-open.ts";
import { BACKUP_TABLES, BACKUP_SKIP_TABLES, unclassifiedTables } from "../src/lib/data-class.ts";
import { APP_ID, isKnownBackupApp } from "../src/lib/legacy-ids.ts";
import * as idKeyedModule from "../src/lib/id-keyed-tables.ts";
import { ensureFeatureTables, FEATURE_TABLES, ensurePartyDetailTables } from "../desktop/feature-schema.mjs";

const root = process.env.SJMR_MASTER_TEST_SOURCE_ROOT || path.resolve(import.meta.dirname, "..");
function compile(file, deps, extra = {}) {
  const module = { exports: {} };
  const source = ts.transpileModule(fs.readFileSync(path.join(root, file), "utf8"), {
    fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(source, { module, exports: module.exports, require: name => deps[name] || new Proxy({}, { get: () => () => undefined }), console, URLSearchParams, Date, setTimeout, clearTimeout, ...extra });
  return module.exports;
}
function nodes(v) { return Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === "object" ? [v, ...nodes(v.props?.children)] : []; }
function selector(props) {
  const state = []; let cursor = 0;
  const react = {
    useState(initial) { const i = cursor++; if (!(i in state)) state[i] = i === 3 ? { top: 0, left: 0, width: 400, maxHeight: 300 } : initial; return [state[i], v => { state[i] = typeof v === "function" ? v(state[i]) : v; }]; },
    useRef(initial) { const i = cursor++; return state[i] ??= { current: initial }; },
    useId() { return "picker-test"; },
    useMemo(fn) { return fn(); }, useEffect() {}, useLayoutEffect() {},
  };
  const api = compile("src/components/search-select.tsx", { react, "react/jsx-runtime": jsx, "react-dom": { createPortal: children => children }, "@/components/ui": { Input: "input" } }, { document: { body: {} }, window: { setTimeout: fn => fn() } });
  return () => { cursor = 0; return api.SearchSelect(props); };
}
test("SearchSelect adds the typed name only by explicit click; Enter still commits a free-text line", () => {
  const created = [], committed = [];
  const render = selector({ items: [], value: "", onChange() {}, getLabel: x => x.name, onCreate: name => created.push(name), createLabel: "Add item", onQueryCommit: q => committed.push(q) });
  nodes(render()).find(n => n.type === "input").props.onChange({ target: { value: "New filter" } });
  const tree = render(), add = nodes(tree).find(n => n.type === "button" && "data-create" in n.props);
  assert.ok(add); assert.equal(created.length, 0);
  nodes(tree).find(n => n.type === "input").props.onKeyDown({ key: "Enter", preventDefault() {}, stopPropagation() {}, currentTarget: {} });
  assert.deepEqual(committed, ["New filter"]); assert.equal(created.length, 0);
  add.props.onClick(); assert.deepEqual(created, ["New filter"]);
});
test("SearchSelect hides creation for exact existing names, errors and callers without Add", () => {
  for (const props of [{ items: [{ id: "1", name: "Filter" }], onCreate() {} }, { items: [], searchError: "offline", onCreate() {} }, { items: [] }]) {
    const render = selector({ value: "", onChange() {}, getLabel: x => x.name, ...props });
    nodes(render()).find(n => n.type === "input").props.onChange({ target: { value: "filter" } });
    assert.ok(!nodes(render()).some(n => n.type === "button" && n.props.className?.includes("text-primary")));
  }
});
test("creation links safely encode names, and optional details accept blank/old records", () => {
  for (const kind of ["customer", "vendor", "item"]) {
    const url = new URL(partyDetails.masterCreatePath(kind, " A & B / دبي "), "https://example.test");
    assert.equal(url.searchParams.get("name"), "A & B / دبي"); assert.equal(url.searchParams.get("create"), "1");
  }
  assert.ok(Object.values(partyDetails.readPartyDetails("bad legacy JSON")).every(v => v === ""));
});
test("master creation keeps an unsaved child invoice open even when separate windows are normally off", async () => {
  const opened = [];
  const deps = {
    "@/lib/doc-open": docOpen,
    "@/lib/ui-prefs": { uiPrefsReady: () => true, wantsNewWindow: () => false, isChildWindow: () => true },
  };
  const api = compile("src/lib/doc-window.ts", deps, { window: {
    sjmrOffice: { openWindow: async payload => opened.push(payload) },
    location: { assign() { throw Error("Must not navigate away from the invoice"); } },
  } });
  assert.equal(await api.openAppPath(partyDetails.masterCreatePath("customer", "New name"), "new-customer", "New customer", { separate: true }), "");
  assert.equal(opened.length, 1);
  assert.equal(new URL(opened[0].path, "https://example.test").searchParams.get("child"), "1");
  const blocked = compile("src/lib/doc-window.ts", deps, { window: { open: () => null } });
  assert.match(await blocked.openAppPath("/inventory?create=1", "item", "New item", { separate: true }), /Allow pop-ups/);
});

async function fixture(t) {
  const db = new PGlite(); t.after(() => db.close());
  for (const file of fs.readdirSync(path.join(root, "migrations")).filter(f => f.endsWith(".sql")).sort()) await db.exec(fs.readFileSync(path.join(root, "migrations", file), "utf8"));
  // Existing books-repair.ts adds these legacy vendor columns outside SQL migrations.
  await db.exec("alter table suppliers add column if not exists city text; alter table suppliers add column if not exists mobile text;");
  const sql = { query: async (q, p = []) => (await db.query(q, p)).rows };
  let role = "ADMIN";
  const createLocalFn = () => ({ middleware() { return this; }, validator(v) { this.v = v; return this; }, handler(h) { const validate = this.v; return input => h({ data: validate ? validate(input.data) : input.data, context: { userId: role } }); } });
  const deps = {
    "@/lib/local-fn": { createLocalFn }, "@/lib/ids": { nid: randomUUID },
    "@/lib/app-db": { appSql: async () => sql, asStr: v => String(v ?? ""), asNum: v => Number(v) || 0, asBool: v => Boolean(v) },
    "@/lib/party-details": partyDetails, "@/lib/party-code": partyCode,
    "@/lib/schema-ready": { onceSchema: async (sql, key, fn) => fn(), resetSchemaReady() {} },
    "../../../desktop/feature-schema.mjs": { ensurePartyDetailTables },
    "@/lib/places-schema": { ensurePlaces: async () => {} },
    "@/lib/party-tax": { resolvePartyTax: async (s, p) => ({ taxId: String(p.taxId || ""), placeId: p.placeId || "" }) },
    "@/lib/tax/meta": { activeRegime: () => "AE", packMeta: () => ({ partyState: false }) },
    "@/lib/tax/party-tax": { checkPostalCode: (r, code) => ({ ok: true, code: String(code || "") }) },
    "@/lib/tax/party-treatment": partyTreatment,
    "@/lib/payment-terms": paymentTerms,
    "@/lib/staff": { requireModule: async () => { if (role === "SALES") throw Error("Permission denied"); return { role }; }, writeAudit: async () => {} },
  };
  const helpers = compile("src/lib/server/helpers.ts", deps);
  deps["./helpers"] = { ...helpers, getSettings: async () => ({ customer_numbering: "Manual", vendor_numbering: "Manual" }) };
  const api = compile("src/lib/server/masters.ts", deps);
  // A backup now validates a complete company manifest, not a two-table approximation.
  for (const name of BACKUP_TABLES) {
    if (FEATURE_TABLES.includes(name) || name === "customers" || name === "suppliers") continue;
    if (name === "settings") await sql.query("create table if not exists settings(id text primary key,module_flags text default '{}')");
    else if (name === "voucher_lines") await sql.query("create table if not exists voucher_lines(id text primary key,voucher_id text,debit double precision default 0,credit double precision default 0)");
    else await sql.query(`create table if not exists ${name}(id text primary key)`);
  }
  const backup = compile("src/lib/local-backup.ts", { ...deps,
    "../../desktop/feature-schema.mjs": { ensureFeatureTables, FEATURE_TABLES },
    "@/lib/data-class": { BACKUP_TABLES, BACKUP_SKIP_TABLES, unclassifiedTables },
    "@/lib/legacy-ids": {APP_ID,isKnownBackupApp},
    "@/lib/tax/profile": { readCompanyProfile: async () => ({ countryCode: "AE", regime: "AE" }), profileFromSettings: () => ({ countryCode: "AE", regime: "AE" }) },
    "@/lib/tax/backup-country": { backupHeaderFor: () => ({}), assertBackupCountry: () => {}, generalJurisdictionOf: () => "" },
    "@/lib/id-keyed-tables": idKeyedModule,
  });
  return { db, sql, helpers, api, backup, setRole: value => { role = value; } };
}
for (const [kind, table, save, mapper] of [["customer", "customers", "saveCustomer", "mapCustomer"], ["vendor", "suppliers", "saveSupplier", "mapSupplier"]]) {
  test(`${kind}: name-only save, optional details round-trip, omitted details survive edits, permission holds`, async t => {
    const f = await fixture(t);
    await ensurePartyDetailTables(f.sql); await ensurePartyDetailTables(f.sql);
    const first = await f.api[save]({ data: { name: "Name only" } });
    assert.ok(first.id, "blank manual code falls back to the existing automatic code allocator");
    const details = { ...partyDetails.readPartyDetails(), legal_name: "Registered & Sons", tin: "1234567890", electronic_scheme: "0235", country_code: "AE", registration_number: "TL-123" };
    const created = await f.api[save]({ data: { name: "Full details", city: "Dubai", party_details: details, phone2: " 06 222 3000 " } });
    let row = (await f.sql.query(`select * from ${table} where id=$1`, [created.id]))[0];
    assert.equal(partyDetails.readPartyDetails(f.helpers[mapper](row).party_details).tin, details.tin);
    assert.equal(f.helpers[mapper](row).phone2, "06 222 3000");
    assert.equal(row.city, "Dubai");
    const saved = await f.backup.exportBooksFrom(f.sql);
    await f.sql.query(`update ${table} set party_details=null, phone2=null where id=$1`, [created.id]);
    await f.backup.restoreBooksTables(f.sql, saved);
    row = (await f.sql.query(`select * from ${table} where id=$1`, [created.id]))[0];
    assert.equal(partyDetails.readPartyDetails(row.party_details).tin, details.tin, "real backup export/restore retains the added column (scoped party table plan)");
    assert.equal(row.phone2, "06 222 3000");
    await f.api[save]({ data: { id: created.id, name: "Renamed" } });
    row = (await f.sql.query(`select * from ${table} where id=$1`, [created.id]))[0];
    assert.equal(partyDetails.readPartyDetails(row.party_details).registration_number, "TL-123");
    assert.equal(row.phone2, "06 222 3000");
    await f.api[save]({ data: { id: created.id, name: "Renamed", phone2: "" } });
    assert.equal((await f.sql.query(`select phone2 from ${table} where id=$1`, [created.id]))[0].phone2, null);
    await f.api[save]({ data: { id: created.id, name: "Renamed", party_details: {} } });
    row = (await f.sql.query(`select * from ${table} where id=$1`, [created.id]))[0];
    assert.ok(Object.values(partyDetails.readPartyDetails(row.party_details)).every(v => !v));
    // Fix 405: the tax treatment round-trips, is kept when not sent, is cleared by empty, and an unknown code is refused.
    await f.api[save]({ data: { id: created.id, name: "Renamed", tax_treatment: "dz_vat_registered" } });
    row = (await f.sql.query(`select * from ${table} where id=$1`, [created.id]))[0];
    assert.equal(f.helpers[mapper](row).tax_treatment, "dz_vat_registered");
    await f.api[save]({ data: { id: created.id, name: "Renamed again" } });
    assert.equal((await f.sql.query(`select tax_treatment from ${table} where id=$1`, [created.id]))[0].tax_treatment, "dz_vat_registered");
    await assert.rejects(f.api[save]({ data: { id: created.id, name: "Renamed", tax_treatment: "made_up" } }), /Tax treatment is not available/);
    await f.api[save]({ data: { id: created.id, name: "Renamed", tax_treatment: "" } });
    assert.equal((await f.sql.query(`select tax_treatment from ${table} where id=$1`, [created.id]))[0].tax_treatment, null);
    const fresh = await f.api[save]({ data: { name: "Exporter", tax_treatment: "non_gcc" } });
    assert.equal((await f.sql.query(`select tax_treatment from ${table} where id=$1`, [fresh.id]))[0].tax_treatment, "non_gcc");
    // Fix 406: payment terms and credit limit round-trip, are kept when not sent, cleared by empty, and bad values are refused.
    await f.api[save]({ data: { id: created.id, name: "Renamed", payment_terms_days: "30", payment_terms_label: "Net 30", credit_limit: "5000" } });
    row = (await f.sql.query(`select * from ${table} where id=$1`, [created.id]))[0];
    assert.deepEqual([f.helpers[mapper](row).payment_terms_days, f.helpers[mapper](row).payment_terms_label, f.helpers[mapper](row).credit_limit], [30, "Net 30", 5000]);
    await f.api[save]({ data: { id: created.id, name: "Renamed again" } });
    assert.equal(Number((await f.sql.query(`select payment_terms_days from ${table} where id=$1`, [created.id]))[0].payment_terms_days), 30);
    await assert.rejects(f.api[save]({ data: { id: created.id, name: "Renamed", payment_terms_days: "-1" } }), /whole days/);
    await assert.rejects(f.api[save]({ data: { id: created.id, name: "Renamed", credit_limit: "abc" } }), /Credit limit/);
    await f.api[save]({ data: { id: created.id, name: "Renamed", payment_terms_days: "", payment_terms_label: "", credit_limit: "" } });
    row = (await f.sql.query(`select payment_terms_days, payment_terms_label, credit_limit from ${table} where id=$1`, [created.id]))[0];
    assert.deepEqual([row.payment_terms_days, row.payment_terms_label, row.credit_limit], [null, null, null]);
    const termsNew = await f.api[save]({ data: { name: "Terms Co", payment_terms_days: 45, credit_limit: 1000 } });
    assert.equal(Number((await f.sql.query(`select payment_terms_days from ${table} where id=$1`, [termsNew.id]))[0].payment_terms_days), 45);
    f.setRole("SALES"); await assert.rejects(f.api[save]({ data: { name: "Denied" } }), /Permission denied/);
    f.setRole("ADMIN"); await assert.rejects(f.api[save]({ data: { name: " " } }), /Name is required/);
    for (const role of ["ACCOUNTANT", "SUPERADMIN"]) {
      f.setRole(role); assert.ok((await f.api[save]({ data: { name: role } })).id);
    }
  });
}
