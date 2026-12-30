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
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix943-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix943-"));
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


// The first Enter in an Extra box is only a line break: no amount changes, and it must be saved all the same.
test("Fix 943: line breaks of the Extra text are saved on a new and on a saved bill, order and invoice, with no second journal", async () => {
  await withBooks(async (run) => {
    await booksQuery("insert into suppliers(id,supplier_code,name) values('s1','S001','Pump House')");
    await booksQuery("insert into customers(id,customer_code,name) values('c1','C001','Falaj Works')");
    await booksQuery("insert into items(id,code,name,unit,is_service,item_kind) values('it1','SV-1','Service visit','NOS',true,'SERVICE')");
    const place = (await booksQuery("select id from places_of_supply where is_default = true"))[0].id;
    const ok = (answer) => { assert.equal(answer.ok, true, JSON.stringify(answer).slice(0, 400)); return answer.value; };
    const line = (extraDesc) => [{ itemId: "it1", description: "Service visit", extraDesc, quantity: 2, unitPrice: 50, amount: 100, vatAmount: 5, unitCode: "NOS" }];
    const books = async () => JSON.stringify([
      await booksQuery("select id, ref_no from vouchers order by id"), await booksQuery("select account_code, debit, credit from voucher_lines order by id"),
      await booksQuery("select balance from suppliers"), await booksQuery("select balance from customers")]);
    const cases = [
      ["bill", "purchases.savePurchase", "purchase_items", "purchase_id", { supplierId: "s1", supplierInvNo: "B-1", purchaseDate: "2026-12-28", chargeType: "STOCK", paymentMethod: "CREDIT", vatKind: "STANDARD", discount: 0 }],
      ["invoice", "sales.saveInvoice", "invoice_items", "invoice_id", { customerId: "c1", invoiceDate: "2026-12-28", paymentMethod: "CREDIT", vatKind: "STANDARD", discount: 0, placeOfSupplyId: place }],
      ["order", "purchases.savePurchaseOrder", "purchase_order_items", "po_id", { supplierId: "s1", poDate: "2026-12-28", vatKind: "STANDARD" }],
    ];
    for (const [name, action, table, owner, data] of cases) {
      const saved = async (id) => (await booksQuery(`select extra_desc from ${table} where ${owner} = $1`, [id])).map((r) => r.extra_desc);
      const { id } = ok(await run(action, { ...data, items: line("Batch 12\nExp 2027") }));
      assert.deepEqual(await saved(id), ["Batch 12\nExp 2027"], `${name}: both lines are saved`);
      const before = await books();
      ok(await run(action, { ...data, id, items: line("\nBatch 12\nExp 2027") }));
      assert.deepEqual(await saved(id), ["\nBatch 12\nExp 2027"], `${name}: a first Enter on a saved document is kept`);
      ok(await run(action, { ...data, id, items: line("Batch 12\nExp 2027") }));
      assert.deepEqual(await saved(id), ["Batch 12\nExp 2027"], `${name}: and taken out again`);
      assert.equal(await books(), before, `${name}: journals and balances stay as they are`);
    }
  });
});
