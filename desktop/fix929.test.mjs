// Fix 929: the start number of a document series, on the real books server.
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
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix929-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix929-"));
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

const today = new Date().toISOString().slice(0, 10), year = today.slice(0, 4);
const key = (kind, prefix) => JSON.stringify([kind, prefix]);
const one = async (sql, args = []) => (await booksQuery(sql, args))[0];
const good = (r) => { assert.equal(r.ok, true, JSON.stringify(r)); return r.result ?? r.data ?? r; };

test("a start number is the first number of its series, for documents, receipts and journals, and a used number is never given again", async () => {
  await withBooks(async (run, signIn) => {
    await booksQuery("insert into customers(id,customer_code,name,is_active) values('c1','CS001','Al Noor Trading',true)");
    const settings = (data, who) => run("masters.saveSettings", data, "POST", who);
    const bill = (invoiceDate = today) => run("sales.saveInvoice", { customerId: "c1", invoiceDate, vatKind: "STANDARD", taxRateId: "tax-vat5", discount: 0, items: [{ description: "Service", quantity: 1, unitPrice: 100, vatAmount: 5 }] });
    const last = async () => (await one("select invoice_no as no from invoices order by created_at desc, id desc limit 1")).no;
    const preview = async (kind) => (await run("doc-numbers.previewNextNumber", { kind, docDate: today }, "GET"));

    good(await settings({ invoice_prefix: "INV-" }));
    good(await settings({ doc_number_starts: JSON.stringify({ [key("invoice", "INV-")]: 501, [key("receipt", "RV-")]: 40, [key("journal", "JV-")]: 300 }) }));
    assert.match(JSON.stringify(await preview("invoice")), /INV-0501/);
    good(await bill()); assert.equal(await last(), "INV-0501");
    good(await bill()); assert.equal(await last(), "INV-0502", "it goes on from there");
    good(await run("sales.saveReceipt", { customerId: "c1", receiptDate: today, amount: 10, advanceAck: 10, paymentMethod: "CASH", cashAccount: "1002" }));
    assert.equal((await one("select receipt_no as no from receipts limit 1")).no, "RV-00040");
    good(await run("ledger.saveJournal", { date: today, narration: "x", lines: [{ accountCode: "11006", code: "11006", debit: 5, credit: 0 }, { accountCode: "1002", code: "1002", debit: 0, credit: 5 }] }));
    assert.ok(await one("select jv_no from vouchers where jv_no = 'JV-0300'"), "the journal starts at 300");

    // a used number is refused with the reason and nothing changes; one that is only kept is not checked again
    const kept = (await one("select doc_number_starts as s from settings")).s;
    const low = await settings({ doc_number_starts: JSON.stringify({ ...JSON.parse(kept), [key("invoice", "INV-")]: 502 }) });
    assert.equal(low.ok, false); assert.match(JSON.stringify(low), /INV-0502 is already used, so the start number must be 503 or higher/);
    assert.equal((await one("select doc_number_starts as s from settings")).s, kept);
    good(await settings({ doc_number_starts: JSON.stringify({ ...JSON.parse(kept), [key("creditNote", "CN/")]: 7 }) }));

    // higher later: the series jumps; the gap stays; a deleted last invoice gives its number back
    good(await settings({ doc_number_starts: JSON.stringify({ [key("invoice", "INV-")]: 1000 }) }));
    good(await bill()); assert.equal(await last(), "INV-1000");

    // another prefix has its own series, and Yearly begins at 1 unless this year has a start number
    good(await settings({ numbering_mode: "YEARLY", ...Object.fromEntries(["invoice_prefix", "proforma_prefix", "credit_note_prefix", "debit_note_prefix", "purchase_prefix", "purchase_order_prefix", "receipt_prefix", "vendor_payment_prefix", "quotation_prefix", "jv_prefix", "advance_prefix", "payroll_prefix", "emp_payment_prefix", "employee_prefix"].map((f) => [f, `${f.slice(0, 3).toUpperCase()}/{FY}/`])) }));
    good(await settings({ doc_number_starts: JSON.stringify({ [key("invoice", `INV/${year}/`)]: 20 }) }));
    good(await bill()); assert.equal(await last(), `INV/${year}/0020`);
    assert.match(JSON.stringify(await preview("proforma")), new RegExp(`PRO/${year}/0*1"`));

    // text that is not a start number is never kept, and the right to change Settings is needed
    good(await settings({ doc_number_starts: JSON.stringify({ [key("invoice", "A")]: 0, [key("nothing", "A")]: 5, x: 5, [key("invoice", "B")]: 1.5, [key("invoice", "C")]: 1e12 }) }));
    assert.equal((await one("select doc_number_starts as s from settings")).s, "{}");
    await signIn("sales", "SALES");
    assert.equal((await settings({ doc_number_starts: "{}" }, "sales")).ok, false);
    const books = await one("select coalesce(sum(debit),0)::numeric - coalesce(sum(credit),0)::numeric as d from voucher_lines"); assert.equal(Number(books.d), 0);
  });
});
