import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { initBooks, closeBooks, booksQuery, handleBooksRequest, rememberLicense, recordLogin } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { hashPassword } from "../src/lib/password.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bundle = "";
after(() => { if (bundle) fs.rmSync(bundle, { recursive: true, force: true }); });

async function withBooks(fn, regime = "") {
  if (!bundle) {
    const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts/build-server-fns.mjs")).href);
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix854-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix854-"));
  const previous = { token: process.env.SJMR_HOST_OPEN_TOKEN, bundle: process.env.SJMR_SERVER_FNS_DIR };
  const token = crypto.randomUUID();
  process.env.SJMR_HOST_OPEN_TOKEN = token;
  process.env.SJMR_SERVER_FNS_DIR = bundle;
  try {
    await initBooks(root);
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings(id,company_name) values('company','Synthetic checks') on conflict(id) do nothing");
    await booksQuery("alter table settings add column if not exists hi_sec_pin text");
    await booksQuery("update settings set hi_sec_pin = $1 where id = 'company'", [await hashPassword("5555")]);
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


const call = async (run, name, data, method = "POST") => {
  const result = await run(name, data, method);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
};
const quoteData = () => ({
  quotationDate: "2026-11-15", validUntil: "2026-12-15", customerId: "c1", terms: "", salesPerson: "", notes: "", discount: 0,
  items: [{ id: "l1", itemId: null, description: "Pump", extraDesc: "Model A", quantity: 1, unitCode: "NOS", unitPrice: 100, amount: 1, vatAmount: 0 }],
});

const booksSql = () => { const sql = (t, ...v) => booksQuery(Array.isArray(t) ? t.reduce((a, x, i) => a + x + (i < v.length ? `$${i + 1}` : ""), "") : t, v); sql.query = (t, p = []) => booksQuery(t, p); return sql; };
const invoiceData = (quotationId, extra = {}) => ({
  invoiceDate: "2026-12-22", customerId: "c1", terms: "AS AGREED", paymentTerms: "AS AGREED", salesPerson: "", notes: "", discount: 0, paymentMethod: "CREDIT", vatKind: "STANDARD",
  subtotal: 100, vatAmount: 5, totalAmount: 105, quotationId,
  items: [{ id: "l1", itemId: null, description: "Pump", extraDesc: "Model A", quantity: 1, unitCode: "NOS", unitPrice: 100, amount: 100, vatAmount: 5 }], ...extra,
});
const refused = async (run, name, data, reason) => {
  const r = await run(name, data);
  assert.equal(r.ok, false, JSON.stringify(r)); assert.match(JSON.stringify(r), reason);
};
const quote = async (id) => (await booksQuery("select status, converted_to_invoice_id as inv, converted_to_proforma_id as pf from quotations where id = $1", [id]))[0];

test("Fix 854: a quotation becomes a tax invoice in one step, once, and is free again when that invoice is deleted", () =>
  withBooks(async (run) => {
    await booksQuery("insert into customers(id,customer_code,name,address) values('c1','C1','Customer','Address')");
    const q = await call(run, "quotes.saveQuotation", quoteData());
    const before = (await booksQuery("select count(*)::int as n from vouchers"))[0].n;
    const inv = await call(run, "sales.saveInvoice", invoiceData(q.id));
    assert.deepEqual(await quote(q.id), { status: "CONVERTED", inv: inv.id, pf: null });
    assert.equal((await booksQuery("select quotation_id from invoices where id = $1", [inv.id]))[0].quotation_id, q.id);
    assert.equal((await booksQuery("select count(*)::int as n from proformas"))[0].n, 0, "no proforma is made on the way");
    const lines = await booksQuery("select sum(debit)::float as d, sum(credit)::float as c from voucher_lines");
    assert.equal((await booksQuery("select count(*)::int as n from vouchers"))[0].n, before + 1); assert.ok(Math.abs(lines[0].d - lines[0].c) < 0.001 && lines[0].d >= 105);
    const row = (await call(run, "quotes.listQuotations", {}, "GET")).find((x) => x.id === q.id);
    assert.equal(row.convertedToInvoiceId, inv.id);

    await refused(run, "sales.saveInvoice", invoiceData(q.id), /already converted/);
    await refused(run, "sales.saveProforma", { proformaDate: "2026-12-22", customerId: "c1", quotationId: q.id, items: invoiceData("").items, discount: 0 }, /already converted/);
    await refused(run, "quotes.convertQuotation", { id: q.id }, /already converted/);
    assert.equal((await booksQuery("select count(*)::int as n from invoices"))[0].n, 1, "a refused save leaves no invoice behind");

    // an edit of the invoice does not convert again
    await call(run, "sales.saveInvoice", { ...invoiceData(undefined), id: inv.id, invoiceNo: inv.invoiceNo, notes: "edited" });
    assert.equal((await quote(q.id)).inv, inv.id);

    await call(run, "sales.deleteInvoice", { id: inv.id, hiSecPin: "5555" });
    assert.deepEqual(await quote(q.id), { status: "DRAFT", inv: null, pf: null });
    const again = await call(run, "sales.saveInvoice", invoiceData(q.id));
    assert.equal((await quote(q.id)).inv, again.id);
  }));

test("Fix 854: refused for a cancelled or missing quotation, and never together with a proforma", () =>
  withBooks(async (run) => {
    await booksQuery("insert into customers(id,customer_code,name,address) values('c1','C1','Customer','Address')");
    const q = await call(run, "quotes.saveQuotation", quoteData());
    await booksQuery("update quotations set status = 'CANCELLED' where id = $1", [q.id]);
    await refused(run, "sales.saveInvoice", invoiceData(q.id), /cancelled/);
    await refused(run, "sales.saveInvoice", invoiceData("nothing"), /Quotation not found/);
    await booksQuery("update quotations set status = 'DRAFT' where id = $1", [q.id]);
    const q2 = await call(run, "quotes.saveQuotation", quoteData());
    const pf = await call(run, "quotes.convertQuotation", { id: q2.id });
    await refused(run, "sales.saveInvoice", invoiceData(q.id, { proformaId: pf.id }), /not both/);
    assert.equal((await booksQuery("select status from proformas where id = $1", [pf.id]))[0].status, "ISSUED", "the proforma is not used up by a refused save");
    assert.equal((await booksQuery("select count(*)::int as n from invoices"))[0].n, 0);
  }));

test("Fix 854: the two conversions are offered side by side, and the invoice form can pick a quotation", () => {
  const src = (p) => fs.readFileSync(path.join(repo, p), "utf8");
  const list = src("src/routes/_authed/quotations/index.tsx"), form = src("src/components/invoice-form.tsx");
  assert.match(list, /"Convert to proforma"/); assert.match(list, /"Convert to tax invoice"/); assert.match(list, /can\("invoices", "add"\)/);
  assert.match(form, /\["invoices", "Convert to tax invoice"\]\] as const\)\.filter\(\(\[to\]\) => can\(to, "add"\)\)/);
  assert.match(form, /quotationId: currentId \? undefined : form\.quotationId \|\| undefined/);
  assert.match(form, /!form\.id && !form\.quotationId && !form\.proformaId \? <CopyLastInvoice /, "Copy last invoice is on the PC too");
  assert.match(src("src/routes/_authed/invoices/new.tsx"), /s\.fromQuotation \? \{ kind: "quotation", id: s\.fromQuotation \}/);
});

test("Fix 854: the last invoice is the latest live one, of the customer or of the company, and needs the right to see invoices", () =>
  withBooks(async (run) => {
    await booksQuery("insert into customers(id,customer_code,name) values('c1','C1','Alpha'),('c2','C2','Beta'),('c3','C3','Gamma')");
    for (const [id, customer, date, status] of [["A", "c1", "2026-12-01", "UNPAID"], ["B", "c1", "2026-12-05", "UNPAID"], ["C", "c1", "2026-12-09", "CANCELLED"], ["D", "c2", "2026-12-07", "PAID"]])
      await booksQuery("insert into invoices(id,invoice_no,customer_id,invoice_date,total_amount,balance,status) values($1,$1,$2,$3,10,0,$4)", [id, customer, date, status]);
    const last = async (customerId) => call(run, "last-invoice.lastInvoice", { customerId }, "GET");
    assert.deepEqual(await last("c1"), { id: "B", no: "B", date: "2026-12-05", customer: "Alpha", total: 10 });
    assert.equal((await last("")).id, "D"); assert.equal(await last("c3"), null);
    await booksQuery("update staff_users set role='SALES', permissions=$1", [JSON.stringify({ invoices: { view: false } })]);
    assert.notEqual((await run("last-invoice.lastInvoice", { customerId: "c1" }, "GET")).ok, true);
  }));
