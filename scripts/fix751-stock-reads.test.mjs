// Fix 751: the stock reports read only the movements they can use. The figures are the ones the whole-table reads gave.
// Real PGlite books, the real report code (transpiled), every report kind, both costing methods.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
import "./test-alias.mjs";
// the "@/lib" alias is registered by the line above, so these are loaded after it (also when the file is run with plain node --test)
const { replayStock, walkMovingAverage, STOCK_ENGINE } = await import("../src/lib/stock-cost.ts");
const { buildStockDetail, buildItemByParty, STOCK_DETAIL_HEADERS, ITEM_PARTY_HEADERS } = await import("../src/lib/stock-detail.ts");
const { stockReportReads } = await import("../src/lib/perf-guard.ts");
const { money, money4 } = await import("../src/lib/money.ts");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const SOURCE = process.env.FIX751_SOURCE || path.join(root, "src/lib/server/stock-reports.ts");
const source = ts.transpileModule(fs.readFileSync(SOURCE, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

async function books() {
  const db = new PGlite();
  await db.exec(`
    create table inventory_categories (id text primary key, name text);
    create table items (id text primary key, code text, name text, sales_description text, unit text, stock_qty numeric default 0, cost_price numeric default 0,
      min_stock numeric default 0, is_service boolean default false, item_kind text default 'INVENTORY', category_id text);
    create table stock_movements (id text primary key, item_id text, type text, quantity numeric, unit_cost numeric, cost_amount numeric, reference text, remarks text,
      move_date date, created_at timestamptz default now(), source_type text, source_id text);
    create table stock_value_events (id text primary key, item_id text, event_date date, amount numeric, created_at timestamptz default now());
    create table purchases (id text primary key, purchase_no text, supplier_inv_no text, purchase_date date, supplier_id text, status text);
    create table customers (id text primary key, name text);
    create table suppliers (id text primary key, name text);
    create table invoices (id text primary key, invoice_date date, customer_id text, status text);
    create table invoice_items (invoice_id text, item_id text, quantity numeric, amount numeric);
    create table purchase_items (purchase_id text, item_id text, quantity numeric, amount numeric);
    create table credit_notes (id text primary key, credit_date date, customer_id text);
    create table credit_note_items (credit_note_id text, item_id text, quantity numeric, amount numeric);
    create table stock_layers (item_id text, layer_date date, source_ref text, qty_left numeric, unit_cost numeric, value_left numeric, seq int);
    insert into inventory_categories values ('c1','Parts');
    insert into items (id, code, name, unit, stock_qty, cost_price, min_stock, category_id) values
      ('a','A1','Filter','NOS',7,10,10,'c1'), ('b','B1','Pump','NOS',0,0,0,'c1'), ('c','C1','Later only','NOS',3,4,0,'c1'), ('d','D1','Untouched','NOS',5,2,0,'c1');
    insert into stock_movements (id, item_id, type, quantity, unit_cost, cost_amount, reference, remarks, move_date, created_at, source_type, source_id) values
      ('m1','a','IN',10,10,100,'P-1','Purchase','2026-01-05','2026-01-05 08:00','Purchase','p1'),
      ('m2','a','OUT',4,10,40,'I-1','Sale','2026-02-10','2026-02-10 08:00','Invoice','i1'),
      ('m3','a','IN',5,12,60,'P-2','Purchase','2026-03-15','2026-03-15 08:00','Purchase','p2'),
      ('m4','a','OUT',4,11,44,'I-2','Sale','2026-05-01','2026-05-01 08:00','Invoice','i2'),
      ('m5','a','IN',2,14,28,'P-3','Purchase','2026-11-20','2026-11-20 08:00','Purchase','p3'),
      ('m6','b','IN',6,5,30,'P-4','Purchase','2025-12-30','2025-12-30 08:00','Purchase','p4'),
      ('m7','b','OUT',2,5,10,'I-3','Sale','2026-03-03','2026-03-03 08:00','Invoice','i3'),
      ('m8','c','IN',3,4,12,'P-5','Purchase','2026-12-01','2026-12-01 08:00','Purchase','p5'),
      ('m9','a','IN',1,13,13,'P-6','Purchase','2026-03-15','2026-03-15 09:00','Purchase','p6');
    insert into stock_value_events values ('v1','a','2026-04-01',5,now()), ('v2','a','2026-12-05',9,now()), ('v3','b','2026-06-01',-2,now());
    insert into purchases values ('p1','PB-1','SUP-1','2026-01-05','s1','POSTED'),('p2','PB-2','SUP-2','2026-03-15','s1','POSTED');
    insert into customers values ('k1','Alpha'),('k2','Beta'); insert into suppliers values ('s1','Gamma');
    insert into invoices values ('i1','2026-02-10','k1','POSTED'),('i2','2026-05-01','k2','POSTED'),('i3','2026-03-03','k1','POSTED'),('i4','2026-02-11','k1','CANCELLED');
    insert into invoice_items values ('i1','a',4,80),('i2','a',4,90),('i3','b',2,25),('i4','a',9,999),('i2','b',1,12);
    insert into purchase_items values ('p1','a',10,100),('p2','a',5,60);
    insert into credit_notes values ('n1','2026-02-20','k1'); insert into credit_note_items values ('n1','a',1,20);
    insert into stock_layers values ('a','2026-03-15','P-2',5,12,60,1);
  `);
  return db;
}

function load(db, method) {
  const sql = { async query(text, params = []) { return (await db.query(text, params)).rows; } };
  const deps = {
    "@/lib/local-fn": { createLocalFn: () => ({ middleware() { return this; }, validator(v) { this.validate = v; return this; }, handler(h) { const validate = this.validate; return (data) => h({ data: validate(data), context: { userId: "reader" } }); } }) },
    "@/lib/auth/middleware": { authMiddleware: {} },
    "@/lib/app-db": { appSql: async () => sql, asNum: (v) => Number(v) || 0, asStr: (v) => String(v ?? "") },
    "@/lib/staff": { requireModule: async () => {} },
    "@/lib/money": { money, money4 },
    "@/lib/stock": { ensureStockSchema: async () => {}, stockValuationMethod: async () => method },
    "@/lib/inventory-adjust-post": { ensureAdjustTables: async () => {} },
    "@/lib/stock-cost": { replayStock, walkMovingAverage, STOCK_ENGINE },
    "@/lib/supplier-bill": { supplierBillLabel: (v) => String(v || "") },
    "@/lib/stock-detail": { buildStockDetail, buildItemByParty, STOCK_DETAIL_HEADERS, ITEM_PARTY_HEADERS },
    "@/lib/perf-guard": { stockReportReads },
  };
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, require: (name) => { assert.ok(name in deps, "Unexpected dependency " + name); return deps[name]; }, Date, console });
  return module.exports.stockReport;
}

const KINDS = ["summary", "valuation", "ledger", "average", "profit", "moves", "age", "low", "detail", "party"];
const RANGES = [["2026-01-01", "2026-12-31"], ["2026-02-01", "2026-04-30"], ["2025-01-01", "2025-12-31"], ["2026-03-15", "2026-03-15"]];

export async function runAll() {
  const out = {};
  for (const method of ["FIFO", "MOVING_AVERAGE"]) {
    const db = await books();
    const stockReport = load(db, method);
    for (const kind of KINDS) {
      for (const [from, to] of RANGES) {
        for (const itemId of kind === "ledger" || kind === "party" ? ["a", "b", ""] : [""]) {
          const r = await stockReport({ kind, from, to, itemId });
          out[`${method} ${kind} ${from}>${to} ${itemId}`] = { headers: r.headers, rows: r.rows, note: r.note };
        }
      }
    }
    await db.close();
  }
  return out;
}

if (process.env.FIX751_DUMP) {
  fs.writeFileSync(process.env.FIX751_DUMP, JSON.stringify(await runAll(), null, 1));
} else {
  test("every stock report gives the same rows as the whole-table reads gave", async () => {
    const expected = JSON.parse(fs.readFileSync(path.join(root, "scripts/fixtures/fix751-stock-reports.json"), "utf8"));
    const actual = JSON.parse(JSON.stringify(await runAll())); // the report runs in a vm: arrays come from another realm
    assert.deepEqual(Object.keys(actual), Object.keys(expected));
    for (const key of Object.keys(expected)) assert.deepEqual(actual[key], expected[key], key);
    assert.ok(Object.values(actual).some((r) => r.rows.length > 0), "the fixture produces rows");
  });

  test("the reports ask the books for less", () => {
    const src = fs.readFileSync(SOURCE, "utf8");
    assert.match(src, /Fix 751/);
    assert.match(src, /where move_date <= \$1 \$\{order\}/);
    assert.match(src, /type = 'OUT' and move_date >= \$1 and move_date <= \$2/);
    assert.match(src, /select distinct on \(item_id\)/);
    assert.match(src, /select distinct item_id from stock_movements/);
    assert.match(src, /invoice_date >= \$1 and i\.invoice_date <= \$2/);
    assert.deepEqual(stockReportReads("summary", "FIFO", ""), { moves: "all", values: true, purchases: false });
    assert.deepEqual(stockReportReads("age", "MOVING_AVERAGE", ""), { moves: "all", values: false, purchases: false });
    assert.equal(stockReportReads("moves", "FIFO", "").purchases, true);
  });
}
