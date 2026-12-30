import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
import * as paymentTerms from "../src/lib/payment-terms.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const noop = async () => {};

// Execute the complete production modules. Only unrelated service boundaries are
// replaced: authentication, tax selection, job access, numbering and journal delivery.
// Stock movement SQL below runs against a real isolated PGlite database.
function load(rel, dependencies = {}) {
  const source = readFileSync(resolve(root, rel), "utf8");
  const compiled = ts.transpileModule(source, {
    fileName: rel.endsWith(".mjs") ? rel + ".ts" : rel,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    reportDiagnostics: true,
  });
  assert.equal((compiled.diagnostics || []).filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);
  const module = { exports: {} };
  vm.runInNewContext(compiled.outputText, {
    exports: module.exports, module, console, setTimeout, clearTimeout,
    require: name => dependencies[name] || {},
  }, { filename: rel });
  return module.exports;
}

const money = load("src/lib/money.ts");
const appDb = load("src/lib/app-db.ts");
const units = load("src/lib/item-units.ts", {
  "@/lib/money": money, "@/lib/item-catalog": load("src/lib/item-catalog.ts"),
});
const costs = load("src/lib/stock-cost.ts", { "./money.ts": money });
const extraLines = load("src/lib/extra-lines.ts");
const helpers = load("src/lib/server/helpers.ts", { "@/lib/app-db": appDb, "@/lib/money": money, "@/lib/extra-lines": extraLines });
const stock = load("src/lib/stock.ts", {
  "../../desktop/feature-schema.mjs": load("desktop/feature-schema.mjs"),
  "@/lib/app-db": appDb,
  "@/lib/ids": { nid: randomUUID },
  "@/lib/money": money,
  "@/lib/item-units": units,
  "@/lib/item-catalog-seed": { ensureItemUnitSchema: noop },
  "@/lib/schema-ready": { sqlScope: s => s },
  "@/lib/stock-cost": costs,
  "@/lib/stock-shortage": { cancelShortageByReturn: async () => 0, settleShortagesForReceipt: noop, returnedCost: async () => null, inClosedYear: async () => false },
});

async function books(t, method = "MOVING_AVERAGE") {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create table settings (id text primary key, stock_valuation_method text, purchase_edit_lock boolean default true, updated_at timestamptz);
    create table items (id text primary key, name text, stock_qty float8, cost_price float8, is_service boolean default false);
    create table invoices (id text primary key, invoice_no text);
    create table credit_notes (id text primary key, invoice_id text, credit_note_no text);
    create table debit_notes (id text primary key, purchase_id text, debit_note_no text);
    create table invoice_items (item_id text, invoice_id text, quantity float8, unit_price float8, unit_factor float8, base_qty float8, sort_order int);
    create table purchase_items (id text, item_id text, purchase_id text, description text, extra_desc text, quantity float8, unit_price float8, amount float8, vat_amount float8, job_id text, sort_order int, unit_label text, unit_factor float8, base_qty float8);
    create table stock_movements (id text primary key, item_id text, type text, quantity float8, reference text, remarks text, move_date date);
    create table suppliers (id text primary key, name text, balance float8 default 0);
    create table vendor_payments (id text primary key, supplier_id text, purchase_id text, amount float8);
    create table vendor_payment_allocations (id text primary key, payment_id text, purchase_id text, amount float8, paid_effect float8);
    create table purchases (id text primary key, purchase_no text, purchase_date text, supplier_id text, supplier_inv_no text, purchase_order_id text,
      subtotal float8, discount float8, vat_amount float8, total_amount float8, paid_amount float8, balance float8, status text, notes text,
      payment_method text, vat_kind text, charge_type text, debit_amount float8, cash_account text, updated_at timestamptz,
      round_off_amount float8 default 0, round_off_method text default 'MANUAL', round_off_enabled boolean default false, itc_blocked boolean default false);
    insert into settings (id,stock_valuation_method,purchase_edit_lock) values ('company','${method}',false);
    insert into items values ('A','Item A',0,5,false);
    insert into suppliers (id,name) values ('S1','Supplier 1'),('S2','Supplier 2');
  `);
  const sql = { query: async (q, p = []) => (await db.query(q, p)).rows };
  await stock.ensureStockSchema(sql);
  return { db, sql };
}

for (const method of ["MOVING_AVERAGE", "FIFO"]) {
  test(`${method}: repeated lines and earlier notes return every unit once`, async t => {
    const { sql } = await books(t, method);
    await sql.query("insert into invoices values ('I','INV-1')");
    await sql.query("insert into credit_notes values ('C1','I','CN-1'),('C2','I','CN-2'),('C3','I','CN-3')");
    await sql.query("insert into debit_notes values ('D1','P','DN-1'),('D2','P','DN-2'),('D3','P','DN-3')");
    for (const sort of [1,2]) {
      await sql.query("insert into invoice_items values ('A','I',1,10,1,1,$1)", [sort]);
      await sql.query("insert into purchase_items (item_id,purchase_id,quantity,unit_price,unit_factor,base_qty,sort_order) values ('A','P',1,10,1,1,$1)", [sort]);
    }
    // Two separate notes must consume a repeated item's earlier-return quantity only once.
    assert.equal(await stock.returnFromInvoice(sql,'I',10,'CN-1','2026-10-15',[], 'C1'),5);
    assert.equal(await stock.returnFromInvoice(sql,'I',10,'CN-2','2026-10-15',[], 'C2'),5);
    assert.equal(await stock.returnFromInvoice(sql,'I',10,'CN-3','2026-10-15',[], 'C3'),0);
    assert.equal(Number((await sql.query("select stock_qty from items where id='A'"))[0].stock_qty),2);
    assert.equal(await stock.returnToVendor(sql,'P',10,'DN-1','2026-10-15','D1'),5);
    assert.equal(await stock.returnToVendor(sql,'P',10,'DN-2','2026-10-15','D2'),5);
    assert.equal(await stock.returnToVendor(sql,'P',10,'DN-3','2026-10-15','D3'),0);
    assert.equal(Number((await sql.query("select stock_qty from items where id='A'"))[0].stock_qty),0);
  });

  test(`${method}: one full note returns both repeated lines and sub-0.50 amounts`, async t => {
    const { sql } = await books(t, method);
    await sql.query("insert into invoices values ('I','INV-1')");
    for (const sort of [1,2]) {
      await sql.query("insert into invoice_items values ('A','I',1,0.20,1,1,$1)", [sort]);
      await sql.query("insert into purchase_items (item_id,purchase_id,quantity,unit_price,unit_factor,base_qty,sort_order) values ('A','P',1,0.20,1,1,$1)", [sort]);
    }
    assert.equal(await stock.returnFromInvoice(sql,'I',0.40,'CN-1','2026-10-15',[], 'C1'),10);
    assert.equal(Number((await sql.query("select stock_qty from items where id='A'"))[0].stock_qty),2);
    assert.equal(await stock.returnToVendor(sql,'P',0.40,'DN-1','2026-10-15','D1'),10);
    assert.equal(Number((await sql.query("select stock_qty from items where id='A'"))[0].stock_qty),0);
  });
}

test("return slicing respects 0-, 2- and 3-decimal currency and saved pack quantities", () => {
  for (const decimals of [0,2,3]) {
    money.setMoneyDecimals(decimals);
    const price = 10 ** -decimals;
    assert.equal(units.returnSlice({ enteredQty: 1, factor: 10, baseQty: 10, priorBase: 0, unitPrice: price, wantedEntered: null, moneyRemain: price }).base,10);
  }
  money.setMoneyDecimals(2);
  assert.equal(units.returnSlice({ enteredQty: 1, factor: 1, baseQty: 1, priorBase: 0, unitPrice: 0, wantedEntered: null, moneyRemain: 1 }).base,0);
});

function purchaseHandler(sql, events) {
  const createLocalFn = () => ({ middleware() { return this; }, validator() { return this; }, handler(fn) { return fn; } });
  const round = ({ before }) => ({ final: before, before, amount: 0, method: "MANUAL", enabled: false });
  return load("src/lib/server/purchases.ts", {
    "@/lib/local-fn": { createLocalFn }, "@/lib/auth/middleware": { authMiddleware: {} },
    "@/lib/app-db": { ...appDb, appSql: async () => sql },
    "@/lib/money": money, "@/lib/ids": { nid: randomUUID },
    "@/lib/tax/released": { assertDocumentsReleased() {} },
    "@/lib/year-open": { assertYearOpen: async () => {} },
    "@/lib/server/filed-period": { guardFiledPeriod: async () => {} },
    "@/lib/server/user-signature": { recordCreator: async () => {}, settingsForDocument: async (_sql, _kind, _id, settings) => settings },
    "@/lib/cheque-settlement": { wantsChequeSettlement: () => false, chequeSettlementInput: () => ({ error: "unused" }), chequeVoucherRequest: () => ({}) },
    "@/lib/staff": { requireModule: async () => ({ name: "Tester" }), writeAudit: noop },
    "@/lib/gst-context": { usesComponentTax: () => false, purchaseTaxOpts: async () => ({}) },
    "@/lib/tax/itc-blocked": { blockedCreditProblem: () => "NOT_APPLICABLE" },
    "@/lib/tax/meta": { activeRegime: () => "AE", generalTax: () => ({ inputRecovery: "yes" }) },
    "./line-taxes": { genExtrasOf: () => [], stampGenExtras: async () => {} },
    "./petty-controls": { readControl: async () => null, readOptions: async () => ({}), saveControl: async () => {}, checkPettyPeriod: async () => {} }, // Fix 793: petty cash controls are a service boundary here
    "./general-print": { withGeneralTax: async (_s, _k, _i, doc) => doc, stampIssueSnapshot: async () => {} },
    "./tax-rates": {
      resolveDocumentVat: async () => ({ percent: 0, taxRateId: "ZERO" }), assertTaxCodesUsable: async () => undefined, stampVatRate: noop, stampItemTax: noop,
      stampTaxNote: noop, applyTaxDefaults: async (s, side, p, items) => items.map(() => "document"),
      applyLineTaxes: async (s, items, chosen, discount) => {
        const subtotal = money.money(items.reduce((n,i) => n + i.amount,0));
        return { subtotal, kind: "ZERO", vatAmount: 0, totalAmount: money.money(subtotal-discount) };
      },
    },
    "@/lib/vat": {
      asChargeType: v => v || "STOCK", asPayMethod: v => v || "CREDIT",
      isImmediatePay: v => v === "CASH" || v === "BANK_TRANSFER", docStatus: () => "UNPAID",
    },
    "@/lib/round-off-schema": { ensureRoundOffAccount: noop, stampRoundOff: noop },
    // Fix 406: due dates and the credit-limit note (not what these guards test).
    "@/lib/payment-terms": paymentTerms,
    "@/lib/payment-terms-schema": { partyTermsOf: async () => null, stampDueDate: async () => "", creditWarningFor: async () => "" },
    "@/lib/round-off": { normalizeRoundOffPolicy: () => ({}), resolveDocumentRoundOff: round },
    "./helpers": {
      ...helpers, getSettings: async () => (await sql.query("select * from settings where id='company'"))[0],
      withDocSave: async (key, fn) => fn(),
      insertRetryingDocNo: async (s, opts, insert) => { await insert("PUR/1"); return { no: "PUR/1" }; },
    },
    "@/lib/server/jobs": { jobAccess: async () => ({ active: false }), assertOpenJobs: noop },
    "@/lib/job-engine": { preserveFrozenJobs: (old, items) => items, closedJobDrift: () => "", isMissingJobColumnError: () => false },
    "@/lib/item-units": units,
    "@/lib/server/item-units": { assertResolved: v => v, resolveDocumentLines: async (s, items) => items.map(i => ({ factor: 1, baseQty: i.quantity })), writeLineUnit: noop },
    "@/lib/server/item-catalog": { stampDocUnit: noop },
    "@/lib/stock": { ...stock, reverseStockRef: noop }, "@/lib/stock-cost": costs,
    "@/lib/journal": {
      reverseJournalBySource: async () => { events.push("reverse"); },
      postPurchaseJournal: async (s, p) => { events.push(p); },
    },
    "@/lib/tax/document-tax": { refreshDocumentTax: noop },
  }).savePurchase;
}

const request = (patch = {}) => ({ data: {
  id: "P", supplierId: "S1", supplierInvNo: "V-1", purchaseDate: "2026-10-15", paymentMethod: "CREDIT", vatKind: "ZERO", chargeType: "STOCK",
  items: [{ itemId: "A", description: "Item A", quantity: 1, unitPrice: 100 }], ...patch,
}, context: { userId: "tester" } });

async function seedBill(sql, paid = 0) {
  await sql.query(`insert into purchases (id,purchase_no,purchase_date,supplier_id,supplier_inv_no,total_amount,subtotal,discount,vat_amount,paid_amount,debit_amount,balance,payment_method,vat_kind,charge_type,cash_account)
    values ('P','PUR/1','2026-10-15','S1','V-1',100,100,0,0,$1::float8,0,100-$1::float8,'CREDIT','ZERO','STOCK','')`,[paid]);
}

test("bill lock: default ON and saved ON block identity edits; OFF allows only unsettled bills", async t => {
  const { sql } = await books(t);
  await seedBill(sql);
  const events = [];
  const save = purchaseHandler(sql, events);
  for (const setting of [true, null]) {
    await sql.query("update settings set purchase_edit_lock=$1",[setting]);
    await assert.rejects(save(request({ supplierId: "S2" })), /locked/);
    await assert.rejects(save(request({ paymentMethod: "CASH" })), /locked/);
    assert.equal(events.length,0);
  }
  await sql.query("update settings set purchase_edit_lock=false");
  await save(request({ supplierId: "S2" }));
  assert.equal((await sql.query("select supplier_id from purchases where id='P'"))[0].supplier_id,"S2");
  assert.equal(events[0],"reverse");
});

test("OFF still rejects paid balances, direct payments, split allocations and debit notes before any posting", async t => {
  const { sql } = await books(t);
  await seedBill(sql);
  const events = [];
  const save = purchaseHandler(sql, events);
  const fixtures = [
    ["update purchases set paid_amount=40", "update purchases set paid_amount=0"],
    ["update purchases set debit_amount=20", "update purchases set debit_amount=0"],
    ["insert into vendor_payments values ('V','S1','P',0)", "delete from vendor_payments"],
    ["insert into vendor_payment_allocations values ('V','PAY','P',0,0)", "delete from vendor_payment_allocations"],
    ["insert into debit_notes values ('D','P','DN-1')", "delete from debit_notes"],
  ];
  for (const [setup, cleanup] of fixtures) {
    await sql.query(setup);
    for (const change of [{ supplierId: "S2" }, { paymentMethod: "CASH" }, { paymentMethod: "BANK_TRANSFER" }]) {
      await assert.rejects(save(request(change)), /payment or debit note/);
    }
    assert.equal(events.length,0);
    const row = (await sql.query("select supplier_id,payment_method from purchases where id='P'"))[0];
    assert.equal(row.supplier_id,"S1"); assert.equal(row.payment_method,"CREDIT");
    await sql.query(cleanup);
  }
});

test("fully discounted purchase passes zero cost to actual stock posting", async t => {
  const { sql } = await books(t);
  const events = [];
  await purchaseHandler(sql, events)(request({ id: undefined, discount: 100 }));
  const item = (await sql.query("select stock_qty,cost_price from items where id='A'"))[0];
  assert.equal(Number(item.stock_qty),1); assert.equal(Number(item.cost_price),0);
  const move = (await sql.query("select unit_cost,cost_amount from stock_movements"))[0];
  assert.equal(Number(move.unit_cost),0); assert.equal(Number(move.cost_amount),0);
  assert.equal(events[0].totalAmount,0);
});

test("Settings switch persists through its real handler, upgrades old books, and stays company-local", async t => {
  const first = await books(t);
  const second = await books(t);
  const createLocalFn = () => ({ middleware() { return this; }, validator() { return this; }, handler(fn) { return fn; } });
  let active = first.sql;
  const save = load("src/lib/server/masters.ts", {
    "@/lib/local-fn": { createLocalFn }, "@/lib/auth/middleware": { authMiddleware: {} },
    "@/lib/app-db": { ...appDb, appSql: async () => active },
    "@/lib/year-open": { assertYearOpen: async () => {} },
    "@/lib/server/filed-period": { guardFiledPeriod: async () => {} },
    "@/lib/server/user-signature": { recordCreator: async () => {}, settingsForDocument: async (_sql, _kind, _id, settings) => settings },
    "@/lib/settings-audit": load("src/lib/settings-audit.ts", { "./settings-save": load("src/lib/settings-save.ts") }),
    "@/lib/settings-access": load("src/lib/settings-access.ts"),
    "@/lib/staff": { writeAudit: async () => {}, requireModule: async (s,u,module,action) => {
      assert.equal(module,"settings"); assert.equal(action,"edit");
      if (u === "denied") throw new Error("Permission denied");
      return { role: "ADMIN", name: "Tester" };
    } },
    "@/lib/tax/meta": { packMeta: () => ({ partyState: false }) },
    "@/lib/server/settings-columns": load("src/lib/server/settings-columns.ts", { "@/lib/schema-ready": load("src/lib/schema-ready.ts") }),
  }).saveSettings;
  await first.sql.query("alter table settings drop column purchase_edit_lock");
  for (const enabled of [false,true,false]) {
    await save({ data: { purchase_edit_lock: enabled }, context: { userId: "allowed" } });
    assert.equal((await first.sql.query("select purchase_edit_lock from settings"))[0].purchase_edit_lock,enabled);
  }
  await second.sql.query("update settings set purchase_edit_lock=true");
  assert.equal((await second.sql.query("select purchase_edit_lock from settings"))[0].purchase_edit_lock,true);
  assert.equal((await first.sql.query("select purchase_edit_lock from settings"))[0].purchase_edit_lock,false);
  await assert.rejects(save({ data: { purchase_edit_lock: true }, context: { userId: "denied" } }), /Permission denied/);
  active = { query: async (q,p) => {
    if (q.startsWith("update settings")) throw new Error("write failed");
    return first.sql.query(q,p);
  } };
  await assert.rejects(save({ data: { purchase_edit_lock: true }, context: { userId: "allowed" } }), /write failed/);
});
