import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test, { after } from "node:test";
import { freeStuckProformas } from "../src/lib/proforma-free.ts";
import { fileURLToPath, pathToFileURL } from "node:url";
import { initBooks, closeBooks, booksQuery, handleBooksRequest, rememberLicense, recordLogin } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bundle = "";
after(() => { if (bundle) fs.rmSync(bundle, { recursive: true, force: true }); });

async function withBooks(fn, before = async () => {}, regime = "") {
  if (!bundle) {
    const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts/build-server-fns.mjs")).href);
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix856-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix856-"));
  const previous = { token: process.env.SJMR_HOST_OPEN_TOKEN, bundle: process.env.SJMR_SERVER_FNS_DIR };
  const token = crypto.randomUUID();
  process.env.SJMR_HOST_OPEN_TOKEN = token;
  process.env.SJMR_SERVER_FNS_DIR = bundle;
  try {
    await initBooks(root);
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings(id,company_name) values('company','Synthetic checks') on conflict(id) do nothing");
    if (regime) await booksQuery("update settings set tax_regime=$1,country_code=$1,currency='INR',state_code='27' where id='company'", [regime]);
    await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active) values('staff','check-admin','check-admin','Check','ADMIN','{}',true)");
    const session = recordLogin({ user_id: "check-admin", username: "check-admin", name: "Check", role: "ADMIN" }, "127.0.0.1", "");
    const run = async (name, data, method = "POST") => {
      const body = { name, method, data, userId: "check-admin" };
      const req = { method: "POST", headers: { "x-sjmr-host-token": token, "x-sjmr-net-session": session }, socket: { remoteAddress: "127.0.0.1" }, on(e, f) { if (e === "data") f(Buffer.from(JSON.stringify(body))); if (e === "end") f(); } };
      const res = { statusCode: 0, body: "", setHeader() {}, end(s) { this.body = String(s || ""); } };
      await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/fn"), 18765);
      return JSON.parse(res.body || "{}");
    };
    // the chart of accounts, tax rates and places of a new UAE company
    const auth = await import("../src/lib/ensure-auth.ts"), sql = booksSql();
    await auth.seedCoa(sql); await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(sql); await auth.applyNewCompanyDefaults(sql);
    await booksQuery("update places_of_supply set is_default = (id = (select id from places_of_supply where is_active = true order by sort_order, name limit 1))");
    // Prepare these temporary books through the same action path as the application.
    await before();
    const ready = await run("delivery.listDeliveryNotes", {}, "GET");
    assert.equal(ready.ok, true, JSON.stringify(ready));
    await fn(run);
  } finally {
    await closeBooks();
    rememberLicense({ state: "none", canPost: false });
    for (const [key, value] of [["SJMR_HOST_OPEN_TOKEN", previous.token], ["SJMR_SERVER_FNS_DIR", previous.bundle]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}


const booksSql = () => { const sql = (t, ...v) => booksQuery(Array.isArray(t) ? t.reduce((a, x, i) => a + x + (i < v.length ? `$${i + 1}` : ""), "") : t, v); sql.query = (t, p = []) => booksQuery(t, p); return sql; };

const proforma = (id, status, invoice) => booksQuery("insert into proformas(id,proforma_no,proforma_date,customer_id,subtotal,vat_amount,total_amount,status,converted_to_invoice_id) values($1,$1,'2026-12-01','c1',100,5,105,$2,$3)", [id, status, invoice]);
const state = async () => Object.fromEntries((await booksQuery("select id, status, converted_to_invoice_id as inv from proformas order by id")).map((r) => [r.id, `${r.status} ${r.inv ?? "-"}`]));

test("Fix 856: opening the books frees a proforma whose invoice is gone, and no other", () => withBooks(async () => {
  assert.deepEqual(await state(), {
    "P-GONE": "ISSUED -", // the invoice was deleted before Fix 855
    "P-KEEP": "CONVERTED INV1", // its invoice is there
    "P-LINK": "CONVERTED OLD2", // another invoice was made from it
    "P-NONE": "CONVERTED -", // no invoice named: nothing is known, so it is left alone
    "P-OPEN": "ISSUED -",
  });
  const audit = await booksQuery("select entity_no, notes from audit_logs where action='PROFORMA_FREED'");
  assert.equal(audit.length, 1); assert.equal(audit[0].entity_no, "P-GONE"); assert.match(audit[0].notes, /deleted earlier/);
  const money = await booksQuery("select (select sum(total_amount) from invoices)::float8 as inv, (select count(*) from vouchers)::int as v, (select balance from customers where id='c1')::float8 as bal");
  assert.deepEqual(money[0], { inv: 210, v: 0, bal: 210 }, "no invoice, journal or balance is touched");
  assert.deepEqual(await freeStuckProformas(booksSql()), [], "a second time there is nothing to do");
}, async () => {
  await booksQuery("insert into customers(id,customer_code,name,balance) values('c1','C1','Alpha',210)");
  await booksQuery("insert into invoices(id,invoice_no,customer_id,invoice_date,total_amount,balance,status) values('INV1','INV1','c1','2026-12-02',105,105,'UNPAID')");
  await proforma("P-GONE", "CONVERTED", "OLD1"); await proforma("P-KEEP", "CONVERTED", "INV1"); await proforma("P-LINK", "CONVERTED", "OLD2"); await proforma("P-NONE", "CONVERTED", null); await proforma("P-OPEN", "ISSUED", null);
  await booksQuery("insert into invoices(id,invoice_no,customer_id,invoice_date,total_amount,balance,status,proforma_id) values('INV2','INV2','c1','2026-12-02',105,105,'UNPAID','P-LINK')");
}));

test("Fix 856: a freed proforma is offered again when an invoice is made", () => withBooks(async (run) => {
  const open = await run("quotes.listOpenProformas", {}, "GET");
  assert.equal(open.ok, true, JSON.stringify(open)); assert.deepEqual(open.value.map((p) => p.id), ["P-GONE"]);
}, async () => { await booksQuery("insert into customers(id,customer_code,name) values('c1','C1','Alpha')"); await proforma("P-GONE", "CONVERTED", "OLD1"); }));
