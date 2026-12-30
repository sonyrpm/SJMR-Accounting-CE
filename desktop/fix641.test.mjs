// Fix 641: the General demo company (real restore path), the General tax report against the ledger, and the backup country rules.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { booksQuery, closeBooks, createDemoCompany, demoNamesFor, initBooks, readCompanyRegistry, rememberLicense, DEMO_COMPANIES, assertBackupCountry as serverAssert } from "./books-server.mjs";
import { assertBackupCountry as appAssert } from "../src/lib/tax/backup-country.ts";
import { buildGeneralTaxReport } from "../src/lib/general-tax-report.ts";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GENERAL = "SJMR Demo General Ltd";
const file = () => JSON.parse(fs.readFileSync(path.join(repo, "public", "demo", "sjmr-demo-general.json"), "utf8"));

test("the General demo file (Fix 643: country None, no tax, no currency mark): no UAE places, balanced books", () => {
  const d = file();
  assert.equal(d.country_code, "GEN");
  const s = d.tables.settings[0];
  assert.equal(s.company_name, GENERAL);
  assert.equal(s.tax_regime, "GEN");
  assert.equal(s.currency_symbol, "none");
  assert.equal(s.invoice_design, "gen-classic");
  const setup = JSON.parse(s.general_tax);
  assert.equal(setup.taxOn, false);
  assert.equal(setup.countryCode, "ZZ");
  assert.equal(setup.countryName, "None");
  assert.equal((d.tables.places_of_supply || []).length, 0, "no emirates in a General company");
  assert.equal(d.tables.invoices.length, 7);
  assert.equal(d.tables.credit_notes.length, 1);
  assert.equal(d.tables.debit_notes.length, 1);
  assert.ok([...d.tables.invoices, ...d.tables.purchases].every((x) => Number(x.vat_amount) === 0), "no tax on any document");
  const debit = d.tables.voucher_lines.reduce((a, l) => a + Number(l.debit), 0);
  const credit = d.tables.voucher_lines.reduce((a, l) => a + Number(l.credit), 0);
  assert.ok(Math.abs(debit - credit) < 0.01, "trial balance is equal");
  // nothing is posted on a tax account
  const codes = new Map(d.tables.accounts.map((a) => [a.id, a.code]));
  const on = (code) => d.tables.voucher_lines.filter((l) => codes.get(l.account_id) === code).length;
  assert.ok(["6014", "6016", "2010", "2011"].every((c) => on(c) === 0), "no tax lines");
  assert.equal(demoNamesFor("GEN")[0], DEMO_COMPANIES.GEN);
  assert.equal(DEMO_COMPANIES.GEN, GENERAL);
});

test("the General demo is created through the real restore path, once; the report figures add up", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix641-"));
  try {
    await initBooks(root);
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    const made = await createDemoCompany({ country: "GEN", file: file() }, null);
    assert.ok(made.id);
    const row = readCompanyRegistry(root).companies.find((c) => c.id === made.id);
    assert.equal(row.demo, true);
    assert.equal(row.country, "GEN");
    const s = (await booksQuery("select tax_regime, general_tax from settings where id = 'company'"))[0];
    assert.equal(s.tax_regime, "GEN");
    assert.equal(JSON.parse(s.general_tax).taxOn, false);
    assert.equal(Number((await booksQuery("select count(*)::int n from invoices"))[0].n), 7);
    await assert.rejects(createDemoCompany({ country: "GEN", file: file() }, null), /already exists/);
    await assert.rejects(createDemoCompany({ country: "AE", file: file() }, null), /not a demo company file|not available|demo/i);
  } finally {
    await closeBooks();
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a General backup restores only into a General company; the app and the books server agree", () => {
  const d = file();
  for (const [open, ok] of [[{ code: "GEN", regime: "GEN" }, true], [{ code: "AE", regime: "AE" }, false], [{ code: "IN", regime: "IN" }, false]]) {
    const a = (() => { try { appAssert(d, open); return "ok"; } catch (e) { return e.message; } })();
    const b = (() => { try { serverAssert(d, open); return "ok"; } catch (e) { return e.message; } })();
    assert.equal(b, a, JSON.stringify(open));
    assert.equal(a === "ok", ok, JSON.stringify([open, a]));
  }
});

test("the tax report: notes off, reverse charge both sides, not recoverable apart, net payable", () => {
  const doc = (kind, id, taxable, tax, extra = {}) => ({ kind, id, date: "2026-11-01", no: id, party: "P", taxNo: "", taxable, tax, total: taxable + tax, vatKind: "", recoverable: true, ...extra });
  const r = buildGeneralTaxReport({
    taxName: "VAT", from: "2026-11-01", to: "2026-11-30",
    sales: [doc("invoice", "i1", 1000, 160), doc("invoice", "i2", 500, 0), doc("credit-note", "c1", 100, 16)],
    purchases: [doc("purchase", "b1", 600, 96), doc("purchase", "b2", 200, 32, { recoverable: false }), doc("purchase", "b3", 300, 48, { vatKind: "REVERSE" }), doc("debit-note", "d1", 50, 8)],
    saleLines: [{ docId: "i1", ratePct: 16, amount: 1000, tax: 160 }, { docId: "i2", ratePct: 0, amount: 500, tax: 0 }],
    purchaseLines: [],
    parts: [{ name: "National", output: 120, input: 60 }],
  });
  assert.deepEqual(r.outputByRate, [{ ratePct: 16, taxable: 1000, tax: 160, category: "standard" }, { ratePct: 0, taxable: 500, tax: 0, category: "zero" }]);
  assert.equal(r.totals.netOutput, 160 - 16 + 48);
  assert.equal(r.totals.netInput, 96 - 8 + 48);
  assert.equal(r.totals.notRecoverable, 32);
  assert.equal(r.totals.payable, 192 - 136);
  assert.deepEqual(r.inputByRate, [{ ratePct: 16, taxable: 600, tax: 96, category: "standard" }]);
  assert.deepEqual(r.parts, [{ name: "National", output: 120, input: 60, net: 60 }]);
});
