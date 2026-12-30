// Fix 863: what the server gives the compact Receipt and Payment screens.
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
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix863-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix863-"));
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
    const { defaultsForRole, stringifyPermissions } = await import("../src/lib/permissions.ts");
    const sessions = {};
    const signIn = async (id, role, change) => {
      const rights = defaultsForRole(role);
      change?.(rights);
      if (id !== "check-admin") await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active) values($1,$1,$1,$1,$2,$3,true)", [id, role, stringifyPermissions(rights)]);
      sessions[id] = recordLogin({ user_id: id, username: id, name: id, role }, "127.0.0.1", "");
    };
    await signIn("check-admin", "ADMIN");
    const run = async (name, data, method = "POST", who = "check-admin") => {
      const body = { name, method, data, userId: who };
      const req = { method: "POST", headers: { "x-sjmr-host-token": token, "x-sjmr-net-session": sessions[who] }, socket: { remoteAddress: "127.0.0.1" }, on(e, f) { if (e === "data") f(Buffer.from(JSON.stringify(body))); if (e === "end") f(); } };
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
    await fn(run, signIn);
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


const NONE = { view: false, add: false, edit: false, delete: false };

test("Fix 863: the party row of a receipt / payment shows the last one, only with the right to see it; open documents carry their due date", () => withBooks(async (run, signIn) => {
  await booksQuery("insert into customers(id,customer_code,name,balance) values('c1','C1','Alpha',300)");
  await booksQuery("insert into suppliers(id,supplier_code,name,balance) values('s1','S1','Beta',80)");
  await booksQuery("insert into invoices(id,invoice_no,customer_id,invoice_date,due_date,subtotal,vat_amount,total_amount,paid_amount,balance,status,payment_method) values('i1','INV-1','c1','2026-09-01','2026-10-01',300,0,300,0,300,'UNPAID','CREDIT')");
  await booksQuery("insert into purchases(id,purchase_no,supplier_inv_no,supplier_id,purchase_date,subtotal,vat_amount,total_amount,paid_amount,balance,status,payment_method) values('p1','PUR-1','B-1','s1','2026-09-01',80,0,80,0,80,'UNPAID','CREDIT')");
  const receipt = (no, day, amount, pdc) => booksQuery("insert into receipts(id,receipt_no,customer_id,receipt_date,amount,payment_method,pdc_status) values($1,$1,'c1',$2,$3,'CASH',$4)", [no, day, amount, pdc]);
  await receipt("R1", "2026-10-02", 50, ""); await receipt("R2", "2026-10-09", 70, ""); await receipt("R3", "2026-11-01", 999, "BOUNCED");
  await booksQuery("insert into vendor_payments(id,payment_no,supplier_id,payment_date,amount,payment_method) values('V1','V1','s1','2026-10-03',20,'CASH')");
  const facts = async (data, who) => run("sale-facts.saleFacts", { itemIds: [], ...data }, "GET", who);
  const a = await facts({ side: "sale", partyId: "c1", voucher: true }); assert.equal(a.ok, true, JSON.stringify(a));
  assert.deepEqual(a.value.party.last, { amount: 70, date: "2026-10-09" }, "a bounced cheque is not a receipt"); assert.equal(a.value.party.balance, 300); assert.equal(a.value.party.overdue, 300);
  assert.deepEqual((await facts({ side: "purchase", partyId: "s1", voucher: true })).value.party.last, { amount: 20, date: "2026-10-03" });
  assert.equal("last" in (await facts({ side: "sale", partyId: "c1" })).value.party, false, "the invoice form does not ask for it");
  await signIn("cashier", "SALES", (p) => { for (const k of ["invoices", "quotations", "proformas", "creditNotes"]) p[k] = { ...NONE }; });
  assert.equal((await facts({ side: "sale", partyId: "c1", voucher: true }, "cashier")).value.party.last.amount, 70, "the receipts right is enough");
  assert.equal((await facts({ side: "sale", partyId: "c1" }, "cashier")).ok, false, "but not for the invoice form");
  await signIn("noreceipts", "SALES", (p) => { p.receipts = { ...NONE }; });
  assert.equal("last" in (await facts({ side: "sale", partyId: "c1", voucher: true }, "noreceipts")).value.party, false);
  const inv = await run("sales.customerInvoices", { customerId: "c1", allocationIds: [] }, "GET"); assert.equal(inv.value[0].dueDate, "2026-10-01"); assert.equal(inv.value[0].date, "2026-09-01");
  const bills = await run("purchases.supplierPurchases", { supplierId: "s1", allocationIds: [] }, "GET"); assert.equal(bills.value[0].supplierInvNo, "B-1"); assert.equal(bills.value[0].dueDate, "");
}));
