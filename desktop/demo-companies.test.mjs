import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { companyLimitDecision, countedCompanies, DEMO_COMPANIES, demoCompanyExists, isDemoCompanyName, publicCompanyList } from "./books-server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILES = { AE: "public/demo/sjmr-demo-uae.json", IN: "public/demo/sjmr-demo-india.json" };
const load = (code) => JSON.parse(fs.readFileSync(path.join(root, FILES[code]), "utf8"));

function verifies(password, stored) {
  const [kind, iterations, salt, expected] = String(stored).split("$");
  if (kind !== "pbkdf2") return false;
  const want = Buffer.from(expected, "base64");
  return crypto.pbkdf2Sync(password, Buffer.from(salt, "base64"), Number(iterations), want.length, "sha256").equals(want);
}

for (const code of ["AE", "IN"]) {
  test(`the ${code} demo file is a complete company: 5 customers, 5 vendors, 2 employees, 3 users, every kind of document`, () => {
    const file = load(code);
    const t = file.tables;
    assert.equal(file.app, "sjmr-accounting");
    assert.equal(file.country_code, code);
    const settings = t.settings.find((r) => r.id === "company");
    assert.equal(settings.company_name, DEMO_COMPANIES[code], "the name inside the file is the name the server checks");
    assert.equal(settings.country_code, code);
    assert.equal(t.customers.length, 5);
    assert.equal(t.suppliers.length, 5);
    assert.equal(t.employees.length, 2);
    assert.deepEqual(t.staff_users.map((u) => `${u.username}:${u.role}`).sort(), ["accountant:ACCOUNTANT", "admin:ADMIN", "sales:SALES"]);
    assert.ok(!JSON.stringify(file).includes("tester"), "no test user travels with the demo");
    for (const table of ["quotations", "proformas", "invoices", "receipts", "credit_notes", "purchase_orders", "purchases", "vendor_payments", "debit_notes", "payroll_runs", "stock_movements", "inventory_adjustments", "vouchers", "voucher_lines", "pos_sale_requests"]) {
      assert.ok(t[table]?.length > 0, `${table} has demo rows`);
    }
    assert.ok(t.invoices.length >= 8 && t.purchases.length >= 5);
    const diff = t.voucher_lines.reduce((a, l) => a + Number(l.debit || 0) - Number(l.credit || 0), 0);
    assert.ok(Math.abs(diff) < 0.005, `the demo books balance (${diff})`);
  });

  test(`the ${code} demo users sign in with admin / admin, accountant / accountant, sales / sales and the Hi-Sec PIN is 1234`, () => {
    const t = load(code).tables;
    for (const name of ["admin", "accountant", "sales"]) {
      const user = t.staff_users.find((u) => u.username === name);
      assert.ok(verifies(name, user.password_hash), name);
      assert.ok(!verifies("wrong", user.password_hash));
      assert.equal(user.is_active, true);
    }
    assert.ok(verifies("1234", t.settings.find((r) => r.id === "company").hi_sec_pin));
  });
}

test("the India demo has parties in several states and HSN codes; the UAE demo has none of that", () => {
  const india = load("IN").tables;
  assert.ok(new Set(india.customers.map((c) => c.place_of_supply_id)).size >= 3);
  assert.ok(india.items.filter((i) => i.hsn_code).length >= 4);
  assert.ok(india.document_tax.some((r) => r.component === "IGST") && india.document_tax.some((r) => r.component === "CGST"));
  const uae = load("AE").tables;
  assert.ok(!uae.items.some((i) => i.hsn_code));
});

test("a demo company is free of the licence's company limit, one per country, and only the real demo name is accepted", () => {
  const reg = { companies: [{ id: "main", name: "Mine", country: "AE" }, { id: "d1", name: DEMO_COMPANIES.AE, country: "AE", demo: true }, { id: "d2", name: DEMO_COMPANIES.IN, country: "IN", demo: true }] };
  assert.equal(countedCompanies(reg), 1);
  assert.equal(companyLimitDecision(countedCompanies(reg), 1).ok, false, "a licence of 1 company is used by the real company");
  assert.equal(companyLimitDecision(countedCompanies({ companies: reg.companies.slice(1) }), 1).ok, true, "the demos alone leave room for a real company");
  assert.equal(demoCompanyExists(reg, "AE"), true);
  assert.equal(demoCompanyExists({ companies: [reg.companies[0]] }, "AE"), false);
  assert.equal(isDemoCompanyName("AE", DEMO_COMPANIES.AE), true);
  assert.equal(isDemoCompanyName("AE", DEMO_COMPANIES.IN), false, "the other country's demo name does not pass");
  assert.equal(isDemoCompanyName("AE", "My Real Company"), false);
  assert.equal(isDemoCompanyName("XX", DEMO_COMPANIES.AE), false);
  assert.deepEqual(publicCompanyList(reg).companies.map((c) => !!c.demo), [false, true, true]);
});

test("the server wiring: demo flag in create, pending, confirm and the first company; checked against the restored name", () => {
  const src = fs.readFileSync(path.join(root, "desktop/books-server.mjs"), "utf8");
  assert.match(src, /demo: body\.demo === true,/);
  assert.match(src, /\.\.\.\(demo \? \{ demo: true \} : \{\}\),\s+createdAt/);
  assert.match(src, /isDemoCompanyName\(pendingCountry, await settingsCompanyName\(\)\)/);
  assert.match(src, /restoreFirstCompany\(body\.backup, \{ demo: body\.demo === true \}\)/);
  assert.match(src, /markRegistryDemo\(rootDir, "main"\)/);
  assert.doesNotMatch(src, /companyLimitDecision\(\(reg[^)]*\|\| \[\]\)\.length/, "no company count that includes the demos is left");
});
