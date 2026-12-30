import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { initBooks, closeBooks, booksQuery, handleBooksRequest, rememberLicense, recordLogin } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bundle = "";
after(() => { if (bundle) fs.rmSync(bundle, { recursive: true, force: true }); });

async function withBooks(fn, regime = "") {
  if (!bundle) {
    const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts/build-server-fns.mjs")).href);
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix859-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix859-"));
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

const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const list = async (run, name, data) => { const r = await run(name, data, "GET"); assert.equal(r.ok, true, JSON.stringify(r).slice(0, 300)); return r.value; };

test("Fix 859: a full list finds the old overdue invoices and bills that are not among its first 200", () => withBooks(async (run) => {
  const today = day(0);
  await booksQuery("insert into customers(id,customer_code,name) values('c1','C1','Alpha'),('c2','C2','Beta')");
  await booksQuery("insert into suppliers(id,supplier_code,name) values('s1','S1','Gamma')");
  // 230 paid documents of the last days hide the old unpaid ones
  await booksQuery("insert into invoices(id,invoice_no,customer_id,invoice_date,total_amount,balance,status) select 'p'||n,'P-'||n,'c1',$1::date-(n%20),10,0,'PAID' from generate_series(1,230) n", [today]);
  await booksQuery("insert into purchases(id,purchase_no,supplier_inv_no,supplier_id,purchase_date,total_amount,balance,status) select 'b'||n,'B-'||n,'B-'||n,'s1',$1::date-(n%20),10,0,'PAID' from generate_series(1,230) n", [today]);
  const inv = (id, customer, age, balance, status) => booksQuery("insert into invoices(id,invoice_no,customer_id,invoice_date,total_amount,balance,status) values($1,$1,$2,$3,100,$4,$5)", [id, customer, day(age), balance, status]);
  await inv("OLD1", "c1", 90, 100, "UNPAID"); await inv("OLD2", "c2", 60, 40, "PARTIALLY_PAID"); await inv("GONE", "c1", 95, 100, "CANCELLED"); await inv("NEW", "c1", 25, 100, "UNPAID");
  await booksQuery("insert into purchases(id,purchase_no,supplier_inv_no,supplier_id,purchase_date,total_amount,balance,status) values('BO','BO','BO','s1',$1,50,50,'UNPAID'),('BN','BN','BN','s1',$2,60,60,'UNPAID')", [day(80), day(25)]);

  const all = await list(run, "sales.listInvoices", {});
  assert.equal(all.length, 200);
  assert.ok(!all.some((row) => row.id === "OLD1"), "the old invoice is outside the first 200");
  const ids = async (name, data) => (await list(run, name, { today, ...data })).map((row) => row.id).sort();
  assert.deepEqual(await ids("sales.listInvoices", { show: "overdue" }), ["OLD1", "OLD2"]);
  assert.deepEqual(await ids("sales.listInvoices", { show: "unpaid" }), ["NEW", "OLD1", "OLD2"]);
  assert.deepEqual(await ids("sales.listInvoices", { show: "overdue", customerId: "c2" }), ["OLD2"]);
  assert.deepEqual(await ids("sales.listInvoices", { show: "unpaid", q: "Alpha" }), ["NEW", "OLD1"]);
  const paid = await list(run, "sales.listInvoices", { show: "paid", today });
  assert.ok(paid.length === 200 && paid.every((row) => row.status === "PAID"));
  assert.equal((await list(run, "sales.listInvoices", { show: "x' or 1=1", today })).length, 200);

  assert.ok(!(await list(run, "purchases.listPurchases", {})).some((row) => row.id === "BO"));
  assert.deepEqual(await ids("purchases.listPurchases", { show: "overdue" }), ["BO"]);
  assert.deepEqual(await ids("purchases.listPurchases", { show: "unpaid", supplierId: "s1", q: "Gamma" }), ["BN", "BO"]);

  // the total line leaves a bounced cheque out: the row says so
  await booksQuery("insert into receipts(id,receipt_no,customer_id,receipt_date,amount,payment_method) values('r1','RV-1','c1',$1,75,'PDC'),('r2','RV-2','c1',$1,25,'CASH')", [today]);
  await booksQuery("update receipts set pdc_status='BOUNCED' where id='r1'");
  const money = Object.fromEntries((await list(run, "sales.listReceipts", {})).map((row) => [row.id, row.pdcStatus]));
  assert.equal(money.r1, "BOUNCED"); assert.notEqual(money.r2, "BOUNCED");
}));
