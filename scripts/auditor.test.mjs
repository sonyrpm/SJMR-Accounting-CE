import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
import { checkAuditTables } from "../src/lib/auditor-check.ts";

const root = path.resolve(import.meta.dirname, "..");
function loader(overrides) {
  const cache = new Map();
  const load = file => {
    file = path.resolve(file);
    if (cache.has(file)) return cache.get(file).exports;
    const mod = { exports: {} }; cache.set(file, mod);
    const source = ts.transpileModule(fs.readFileSync(file, "utf8"), { fileName: file.endsWith(".mjs") ? file + ".ts" : file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const require = name => {
      if (name in overrides) return overrides[name];
      if (name === "clsx") return { clsx: (...a) => a.flat().filter(Boolean).join(" "), default: (...a) => a.flat().filter(Boolean).join(" ") };
      if (name.startsWith("@noble/") || /backup-codec/.test(name)) return {};
      let next = name.startsWith("@/") ? path.join(root, "src", name.slice(2)) : name.startsWith(".") ? path.resolve(path.dirname(file), name) : null;
      if (!next) throw Error("Unexpected dependency " + name);
      if (!path.extname(next)) next += ".ts";
      return load(next);
    };
    vm.runInNewContext(source, { module: mod, exports: mod.exports, require, Date, console, setTimeout, clearTimeout }, { filename: file });
    return mod.exports;
  };
  return file => load(path.join(root, file));
}
const coverage = [{ name: "Fixtures", status: "checked", rows: 1, detail: "Complete fixture" }];
function books() {
  return { accounts: [{ id: "a", code: "1000", name: "Bank", type: "ASSET" }, { id: "s", code: "10000", name: "Sales", type: "REVENUE" }], vouchers: [{ id: "v", entry_no: 1, voucher_date: "2020-01-01", source_type: "Invoice", source_id: "i" }], voucher_lines: [{ id: "l1", voucher_id: "v", account_code: "1000", debit: 100, credit: 0 }, { id: "l2", voucher_id: "v", account_code: "10000", debit: 0, credit: 100 }], invoices: [{ id: "i", invoice_no: "INV-1", customer_id: "c", total_amount: 100, balance: 100, paid_amount: 0, credit_amount: 0 }], customers: [{ id: "c" }] };
}

test("full check includes old dates, balances journals and never changes its input", () => {
  const data = books(), before = JSON.stringify(data);
  const r = checkAuditTables(data, coverage);
  assert.equal(r.errors, 0); assert.equal(r.warnings, 0); assert.equal(r.vouchers, 1);
  assert.equal(r.journals[0].date, "2020-01-01"); assert.equal(r.debit, 100); assert.equal(r.credit, 100);
  assert.equal(JSON.stringify(data), before);
});
test("unbalanced, orphan, missing account, duplicate posting and broken history are found together", () => {
  const b = books(); b.voucher_lines[1].credit = 90; b.voucher_lines[1].account_code = "missing";
  b.voucher_lines.push({ id: "orphan", voucher_id: "absent", debit: 1, credit: 0 });
  b.vouchers.push({ id: "dup", entry_no: 2, source_type: "Invoice", source_id: "i", reversal_of: "" });
  b.vouchers[0].replaced_by = "missing";
  const r = checkAuditTables(b, coverage);
  for (const name of ["Unbalanced journal", "Orphan journal line", "Missing account", "Duplicate live posting", "Broken journal history", "Trial Balance difference"]) assert.ok(r.findings.some(f => f.check === name), name);
});
test("original/reversal/replacement history is retained without double counting live balances", () => {
  const b = books(); b.vouchers[0].reversed_by = "rev"; b.vouchers[0].status = "REVERSED";
  b.vouchers.push({ id: "rev", reversal_of: "v", voucher_type: "REVERSAL" }, { id: "new", source_type: "Invoice", source_id: "i" });
  b.voucher_lines.push({ id: "r1", voucher_id: "rev", account_code: "1000", credit: 100 }, { id: "r2", voucher_id: "rev", account_code: "10000", debit: 100 }, { id: "n1", voucher_id: "new", account_code: "1000", debit: 100 }, { id: "n2", voucher_id: "new", account_code: "10000", credit: 100 });
  const r = checkAuditTables(b, coverage);
  assert.equal(r.liveVouchers, 1); assert.equal(r.debit, 100); assert.equal(r.credit, 100);
  assert.equal(r.journals.length, 3); assert.equal(r.errors, 0);
});
test("document balances, allocations and negative stock produce actionable findings", () => {
  const b = books(); b.invoices[0].balance = 80;
  b.purchases = [{ id: "p", supplier_inv_no: "V-1", supplier_id: "s", total_amount: 100, paid_amount: 20, debit_amount: 10, balance: 80 }]; b.suppliers = [{ id: "s" }];
  b.receipts = [{ id: "r", receipt_no: "R1", customer_id: "other", amount: 20, discount_amount: 0, pdc_status: "BOUNCED" }];
  b.receipt_allocations = [{ id: "a", receipt_id: "r", invoice_id: "i", amount: 30 }];
  b.items = [{ id: "item", code: "I1", stock_qty: -2 }]; b.stock_movements = [{ id: "move", item_id: "gone" }];
  const r = checkAuditTables(b, coverage);
  for (const name of ["Invoice balance mismatch", "Bill balance mismatch", "Overallocated payment", "Allocation party mismatch", "Inactive cheque allocation", "Negative stock", "Orphan stock movement"]) assert.ok(r.findings.some(f => f.check === name), name);
});
test("restricted or unavailable sections can never produce a complete result", () => {
  const r = checkAuditTables({}, [{ name: "Journals", status: "unavailable", rows: 0, detail: "Missing" }]);
  assert.equal(r.incomplete, 1); assert.match(r.status, /Incomplete/);
});

async function fixture(t) {
  const db = new PGlite(); t.after(() => db.close());
  const tables = ["vouchers", "voucher_lines", "accounts", "invoices", "invoice_items", "purchases", "purchase_items", "customers", "suppliers", "receipts", "receipt_allocations", "vendor_payments", "vendor_payment_allocations", "credit_notes", "debit_notes", "proformas", "proforma_items", "quotations", "quotation_items", "items", "stock_movements", "tax_return_settlements", "tax_return_payments", "tax_return_adjustments"];
  for (const name of tables) await db.exec(`create table ${name} (id text primary key, code text, name text, type text, source_type text, source_id text, voucher_id text, account_code text, debit numeric, credit numeric, reversed_by text, reversal_of text, status text, entry_no integer, voucher_date date)`);
  let role = "ADMIN", permissions = "{}", failRead = false;
  const queries = [], overrides = {};
  const load = loader(overrides), perms = load("src/lib/permissions.ts"), flags = load("src/lib/module-flags.ts");
  Object.assign(overrides, {
    "@/lib/local-fn": { createLocalFn: () => ({ middleware() { return this; }, handler(h) { return () => h({ context: { userId: role } }); } }) },
    "@/lib/auth/middleware": { authMiddleware: {} },
    "@/lib/app-db": { appSql: async () => ({ query: async q => {
      queries.push(q); assert.match(q.trim(), /^select\b/i, "audit must issue SELECT only");
      if (failRead && q.includes("as generated_at")) throw Error("Snapshot read failed");
      return (await db.query(q)).rows;
    } }) },
    "@/lib/staff": { requireModule: async (_sql,_id,module,action) => {
      if (!perms.hasPerm(permissions,module,action,role) || !flags.isModuleEnabled(undefined,module)) throw Error("Permission denied");
      return { role, permissions };
    } },
  });
  const api = load("src/lib/server/auditor.ts");
  return { db, queries, run: api.runFullAudit, setRole(r,p="{}") { role=r; permissions=p; }, licence(list) { flags.setLicensedModules(list); }, fail() { failRead=true; }, regime(id) { load("src/lib/tax/meta.ts").setActiveRegime(id); } };
}
test("real server action reads one SELECT snapshot, includes every available table and never writes", async t => {
  const f = await fixture(t); const result = await f.run();
  assert.equal(result.errors,0); assert.equal(result.incomplete,0);
  assert.equal(f.queries.filter(q => q.includes("as generated_at")).length,1);
  assert.ok(result.coverage.some(c => c.name.includes("tax engine") && c.status === "checked"));
  f.regime("IN"); assert.equal((await f.run()).errors,0);
});
test("existing permission and licence gates reject reads before snapshot access", async t => {
  const f = await fixture(t);
  f.setRole("VIEWER", JSON.stringify({ logs: { view: false } })); await assert.rejects(f.run(),/Permission denied/); assert.equal(f.queries.length,0);
  f.setRole("VIEWER", JSON.stringify({ reports: { view: false } })); await assert.rejects(f.run(),/Permission denied/); assert.equal(f.queries.length,0);
  f.setRole("ADMIN"); f.licence(["reports"]); await assert.rejects(f.run(),/Permission denied/); assert.equal(f.queries.length,0);
});
test("allowed lower role sees explicit gaps, and failed/missing inputs never become clean results", async t => {
  const f = await fixture(t);
  f.setRole("VIEWER", JSON.stringify({ logs: { view: true }, reports: { view: true }, inventory: { view: false } }));
  let r = await f.run(); assert.ok(r.incomplete > 0); assert.ok(r.coverage.some(c => c.status === "restricted"));
  f.setRole("ADMIN"); await f.db.exec("drop table voucher_lines"); r = await f.run();
  assert.ok(r.incomplete > 0); assert.match(r.status,/Incomplete/);
  f.setRole("VIEWER", JSON.stringify({ ...Object.fromEntries([...new Set([...fs.readFileSync(path.join(root, "src/lib/server/auditor.ts"), "utf8").matchAll(/module: "(\w+)"/g)].map(m => m[1]))].map(m => [m, { view: false }])), logs: { view: true }, reports: { view: true } }));
  r = await f.run(); assert.ok(r.incomplete > 0); assert.match(r.status,/Incomplete/); assert.equal(r.vouchers,0, "Fix 925: no section allowed is still an answer, not an SQL error"); f.setRole("ADMIN");
  f.fail(); await assert.rejects(f.run(),/Snapshot read failed/);
});
test("empty and populated companies are isolated between runs", async t => {
  const f = await fixture(t);
  await f.db.exec("insert into vouchers(id,entry_no) values ('company-A',1)");
  assert.equal((await f.run()).errors,1);
  await f.db.exec("delete from vouchers");
  const r = await f.run(); assert.equal(r.vouchers,0); assert.equal(r.findings.length,0);
});

test("payroll journal details stay hidden from a lower role without payroll permission", async t => {
  const f = await fixture(t);
  f.setRole("SALES", JSON.stringify({ logs: { view: true }, reports: { view: true }, journals: { view: true }, accounts: { view: true } }));
  await f.db.exec("insert into vouchers(id,entry_no,source_type,source_id) values ('salary-secret',987,'EmployeePayment','employee-secret')");
  const r = await f.run();
  assert.equal(r.journals.length,0);
  assert.ok(r.findings.some(x => x.reference === "Restricted journal" && x.id === ""));
  assert.ok(!JSON.stringify(r).includes("salary-secret"));
  assert.ok(!JSON.stringify(r).includes("employee-secret"));
});

test("auditor: line VAT rounding that cancels within a document is not a finding; real differences still are", async () => {
  const { netLineVatRounding } = await import("../src/lib/auditor-check.ts");
  const d = (docId, field, stored, expected, docType = "invoice") => ({ docType, docId, docNo: docId, field, stored, expected, note: "", severity: "fils" });
  // invoice 2026/21: line 1 is 0.01 low, line 2 is 0.01 high, document VAT exact (VAT-inclusive pricing)
  const cancelling = [d("2026/21", "line 1 vat_amount", 17.14, 17.15), d("2026/21", "line 2 vat_amount", 4.77, 4.76)];
  assert.deepEqual(netLineVatRounding(cancelling), { kept: [], cancelled: 2 });
  // same for purchase bills (shared checker)
  assert.equal(netLineVatRounding([d("p1", "line 1 vat_amount", 1.01, 1.0, "purchase"), d("p1", "line 2 vat_amount", 2.0, 2.01, "purchase")]).cancelled, 2);
  // a real document-level 0.01 VAT mismatch stays, with its line difference
  const docLevel = [d("2026/22", "line 1 vat_amount", 17.14, 17.15), d("2026/22", "vat_amount", 17.14, 17.15), d("2026/22", "total_amount", 359.99, 360)];
  assert.deepEqual(netLineVatRounding(docLevel), { kept: docLevel, cancelled: 0 });
  // a single 0.01 line difference that does not cancel stays
  const single = [d("2026/23", "line 1 vat_amount", 5.01, 5.0)];
  assert.equal(netLineVatRounding(single).kept.length, 1);
  // a line difference above 0.01 stays, and keeps its offsetting partner too
  const big = [d("2026/24", "line 1 vat_amount", 10.0, 10.05), d("2026/24", "line 2 vat_amount", 3.05, 3.0)];
  assert.deepEqual(netLineVatRounding(big), { kept: big, cancelled: 0 });
  // other documents are unaffected
  const mixed = [...cancelling, ...single];
  assert.deepEqual(netLineVatRounding(mixed).kept, single);
});

test("auditor wiring: the server applies the line VAT netting before listing tax findings", () => {
  const src = fs.readFileSync(path.join(root, "src/lib/server/auditor.ts"), "utf8");
  assert.match(src, /const netted = netLineVatRounding\(tax\.differences\)/);
  assert.match(src, /for \(const d of netted\.kept\) result\.findings\.push/);
  assert.doesNotMatch(src, /for \(const d of tax\.differences\) result\.findings\.push/);
});

test("Auditor checks saved UAE VAT by PINT rate, preserves exact reconciliations and reads only audit fields", async t => {
  const f = await fixture(t);
  f.regime("AE");
  await f.db.exec(`
    alter table invoices add invoice_no text, add invoice_date date, add customer_id text, add vat_kind text,
      add subtotal numeric, add discount numeric, add vat_amount numeric, add total_amount numeric, add balance numeric, add vat_rate_pct numeric default 5;
    alter table invoice_items add invoice_id text, add amount numeric, add vat_amount numeric, add quantity numeric,
      add unit_price numeric, add tax_rate_value numeric, add sort_order int, add audit_unused_payload text;
    insert into customers(id) values ('buyer');
    insert into invoices(id, invoice_no, invoice_date, customer_id, vat_kind, subtotal, discount, vat_amount, total_amount, balance)
      values ('i1','2026/124','2026-12-14','buyer','STANDARD',838.10,0,41.90,880,880),
             ('i2','2026/49','2026-12-14','buyer','STANDARD',1238.10,0,61.90,1300,1300);
    insert into invoice_items(id,invoice_id,amount,vat_amount,quantity,unit_price,tax_rate_value,sort_order,audit_unused_payload)
      values ('l1','i1',552.38,27.62,1,552.38,5,0,repeat('unused',100000)),
             ('l2','i1',285.72,14.28,1,285.72,5,1,null),
             ('l3','i2',1238.10,61.90,1,1238.10,5,0,null);
    alter table credit_notes add credit_note_no text, add invoice_id text, add customer_id text, add amount numeric, add vat_amount numeric;
    create table credit_note_items (id text primary key, credit_note_id text, amount numeric, vat_amount numeric, sort_order int);
    insert into credit_notes(id, credit_note_no, invoice_id, customer_id, amount, vat_amount)
      values ('cn', 'CN1', 'i2', 'buyer', 1300, 61.90);
    insert into credit_note_items values ('cni', 'cn', 1238.10, 61.90, 0);
  `);
  let r = await f.run();
  const taxFindings = result => result.findings.filter(finding => finding.check.startsWith("Tax:"));
  assert.equal(taxFindings(r).length, 0);
  assert.equal(r.coverage.find(c => c.name === "UAE PINT AE monetary rules").rows, 3);
  const snapshot = f.queries.find(q => q.includes("as generated_at"));
  assert.match(snapshot, /select id, invoice_id, amount, vat_amount, tax_rate_value, sort_order, quantity, unit_price from invoice_items/);
  assert.doesNotMatch(snapshot, /audit_unused_payload/);

  await f.db.exec("update invoices set total_amount = 880.01, balance = 880.01 where id = 'i1'");
  r = await f.run();
  assert.ok(taxFindings(r).some(x => x.reference === "2026/124" && x.severity === "error" && /stored payable is 880.01/.test(x.detail)));

  await f.db.exec(`
    update invoice_items set vat_amount = 61.88 where id = 'l3';
    update invoices set total_amount = 1299.98, balance = 1299.98, vat_amount = 61.88 where id = 'i2';
  `);
  r = await f.run();
  assert.ok(taxFindings(r).some(x => x.reference === "2026/49" && /aligned-ibrp-s-09/.test(x.detail)));
  await f.db.exec("update invoices set vat_amount = 61.89 where id = 'i2'; update credit_notes set amount = 1300.01 where id = 'cn'");
  r = await f.run();
  assert.ok(taxFindings(r).some(x => x.reference === "2026/49" && /line VAT adds up/.test(x.detail)));
  assert.ok(taxFindings(r).some(x => x.reference === "CN1" && x.check === "Tax: PINT AE credit note amounts"));

  // Real inventory warnings remain visible with the same UAE settings.
  await f.db.exec("alter table items add stock_qty numeric; insert into items(id,code,stock_qty) values ('stock','FL-0013',-30)");
  r = await f.run();
  assert.ok(r.findings.some(x => x.reference === "FL-0013" && x.check === "Negative stock"));
});
