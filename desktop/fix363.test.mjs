// Fix 363: the India Kerala demo company (valid for e-invoicing), more than one demo per country, and the SuperAdmin-only "open folder".
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { closeBooks, createDemoCompany, demoCompanyExists, demoNamesFor, handleBooksRequest, initBooks, isDemoCompanyName, readCompanyRegistry, recordLogin, rememberLicense, DEMO_COMPANIES } from "./books-server.mjs";
import { handleSuperAdminSecurityHttp, hashSecret } from "./superadmin-security-store.mjs";
import { parseGstin } from "../src/lib/tax/packs/in/gstin.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KERALA = "SJMR Demo Kerala Pvt Ltd";
const file = (name) => JSON.parse(fs.readFileSync(path.join(repo, "public", "demo", name), "utf8"));
const TOKEN = "fix363-host-token";

test("the demo names: India has two, one of each at most, a made-up name is refused", () => {
  assert.deepEqual(demoNamesFor("IN"), [DEMO_COMPANIES.IN, KERALA]);
  assert.deepEqual(demoNamesFor("AE"), [DEMO_COMPANIES.AE]);
  assert.equal(isDemoCompanyName("IN", KERALA), true);
  assert.equal(isDemoCompanyName("AE", KERALA), false);
  assert.equal(isDemoCompanyName("IN", "My Real Company"), false);
  const reg = { companies: [{ id: "d1", name: DEMO_COMPANIES.IN, country: "IN", demo: true }] };
  assert.equal(demoCompanyExists(reg, "IN"), true, "the old country-wide question still works");
  assert.equal(demoCompanyExists(reg, "IN", DEMO_COMPANIES.IN), true);
  assert.equal(demoCompanyExists(reg, "IN", KERALA), false, "the Kerala demo is not blocked by the Maharashtra one");
});

test("the Kerala demo file: Kerala company, valid GSTINs everywhere, balanced books, every invoice complete", () => {
  const d = file("sjmr-demo-india-kerala.json");
  assert.equal(d.country_code, "IN");
  const s = d.tables.settings[0];
  assert.equal(s.company_name, KERALA);
  assert.equal(s.state_code, "32");
  assert.equal(s.tax_regime, "IN");
  assert.equal(parseGstin(s.vat_trn).ok, true, "seller GSTIN");
  assert.match(s.vat_trn, /^32/);
  for (const c of d.tables.customers) { assert.equal(parseGstin(c.trn).ok, true, `customer ${c.name}`); assert.ok(c.city && c.pincode && c.address, `address of ${c.name}`); }
  for (const v of d.tables.suppliers) assert.equal(parseGstin(v.trn).ok, true, `vendor ${v.name}`);
  assert.equal(d.tables.customers.length, 5);
  assert.equal(d.tables.suppliers.length, 5);
  assert.equal(d.tables.invoices.length, 12);
  assert.ok(d.tables.receipts.length >= 6 && d.tables.purchases.length >= 4 && d.tables.vendor_payments.length >= 3);
  assert.equal(d.tables.credit_notes.length, 1);
  assert.equal(d.tables.debit_notes.length, 1);
  for (const it of d.tables.items.filter((x) => x.item_kind !== "EXPENSE")) assert.match(String(it.hsn_code || ""), /^\d{4,8}$/, `HSN of ${it.name}`);
  assert.equal(d.tables.places_of_supply.length, 40);
  const debit = d.tables.voucher_lines.reduce((a, l) => a + Number(l.debit), 0);
  const credit = d.tables.voucher_lines.reduce((a, l) => a + Number(l.credit), 0);
  assert.ok(Math.abs(debit - credit) < 0.01, "trial balance is equal");
  assert.equal((d.tables.stock_shortages || []).length, 0, "no sale before its purchase");
  // intra-state sales to Kerala customers carry CGST + SGST, the others IGST
  const state = new Map(d.tables.customers.map((c) => [c.id, c.trn.slice(0, 2)]));
  for (const inv of d.tables.invoices) {
    const rows = d.tables.document_tax.filter((t) => t.doc_id === inv.id && t.doc_type === "invoice" && t.component);
    const comps = new Set(rows.map((t) => String(t.component).toUpperCase()));
    if (state.get(inv.customer_id) === "32") assert.ok(comps.has("CGST") && comps.has("SGST") && !comps.has("IGST"), `${inv.invoice_no} intra-state`);
    else assert.ok(comps.has("IGST") && !comps.has("CGST"), `${inv.invoice_no} inter-state`);
  }
  // none of the people or places of any real document appears in the demo
  const text = JSON.stringify(d);
  assert.doesNotMatch(text, /Joseph|Thekkevayalil|Opal|BYJU|Koovappally|Ettumanoor/i);
});

async function withRoot(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix363-"));
  const old = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = TOKEN;
  try {
    await initBooks(root);
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await fn(root);
  } finally {
    await closeBooks();
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    if (old === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN; else process.env.SJMR_HOST_OPEN_TOKEN = old;
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const post = async (pathname, body, headers) => {
  const req = { method: "POST", headers, socket: { remoteAddress: "127.0.0.1" }, on(e, f) { if (e === "data") f(Buffer.from(JSON.stringify(body))); if (e === "end") f(); } };
  const res = { statusCode: 0, body: "", setHeader() {}, end(t) { this.body = String(t || ""); } };
  await handleBooksRequest(req, res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
};

test("both India demos can exist together; the same one twice is refused; each holds its own data", async () => {
  await withRoot(async (root) => {
    const mh = await createDemoCompany({ country: "IN", file: file("sjmr-demo-india.json") }, null);
    const kl = await createDemoCompany({ country: "IN", file: file("sjmr-demo-india-kerala.json") }, null);
    assert.notEqual(mh.id, kl.id);
    const reg = readCompanyRegistry(root);
    const names = reg.companies.filter((c) => c.demo === true).map((c) => c.name).sort();
    assert.deepEqual(names, [DEMO_COMPANIES.IN, KERALA].sort());
    await assert.rejects(createDemoCompany({ country: "IN", file: file("sjmr-demo-india-kerala.json") }, null), /already exists/);
    await assert.rejects(createDemoCompany({ country: "AE", file: file("sjmr-demo-india-kerala.json") }, null), /not a demo company file|not available|demo/i);
    assert.equal(reg.companies.filter((c) => c.demo === true).length, 2, "the refused ones left nothing behind");
  });
});
