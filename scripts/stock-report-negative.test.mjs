import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { replayStock, walkMovingAverage, STOCK_ENGINE } from "../src/lib/stock-cost.ts";
import { money, money4 } from "../src/lib/money.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = ts.transpileModule(fs.readFileSync(path.join(root, "src/lib/server/stock-reports.ts"), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function fixture(method, { moves = [], values = [], qty = -10, cost = 0, denied = false } = {}) {
  const queries = [];
  const sql = { async query(text) {
    queries.push(text);
    assert.match(text.trim(), /^select\b/i, "Running a report must not write books");
    if (text.includes("from items")) return [{ id: "item", code: "FL-0005", name: "Filter", stock_qty: qty, cost_price: cost, item_kind: "INVENTORY", is_service: false }];
    if (text.includes("from stock_movements")) return moves;
    if (text.includes("from stock_value_events")) return values;
    if (text.includes("from purchases")) return [];
    throw Error("Unexpected SQL: " + text);
  } };
  let permissionChecks = 0;
  const deps = {
    "@/lib/local-fn": { createLocalFn: () => ({ middleware() { return this; }, validator(v) { this.validate = v; return this; }, handler(h) { const validate = this.validate; return data => h({ data: validate(data), context: { userId: "reader" } }); } }) },
    "@/lib/auth/middleware": { authMiddleware: {} },
    "@/lib/app-db": { appSql: async () => sql, asNum: v => Number(v) || 0, asStr: v => String(v ?? "") },
    "@/lib/staff": { requireModule: async (s, user, module, action) => { permissionChecks++; assert.equal(module, "reports"); assert.equal(action, "view"); if (denied) throw Error("Permission denied"); } },
    "@/lib/money": { money, money4 },
    "@/lib/stock": { ensureStockSchema: async () => {}, stockValuationMethod: async () => method },
    "@/lib/inventory-adjust-post": { ensureAdjustTables: async () => {} },
    "@/lib/stock-cost": { replayStock, walkMovingAverage, STOCK_ENGINE },
    "@/lib/supplier-bill": { supplierBillLabel: v => String(v || "") },
    "@/lib/stock-detail": { buildStockDetail: () => [], buildItemByParty: () => [], STOCK_DETAIL_HEADERS: [], ITEM_PARTY_HEADERS: [] },
    "@/lib/perf-guard": { stockReportReads: (kind, method, itemId) => {
      if (kind === "low" || kind === "reconcile" || kind === "layers" || kind === "party") return { moves: "none", values: false, purchases: false };
      if (kind === "age" && method === "FIFO") return { moves: "none", values: false, purchases: false };
      if (kind === "ledger") return itemId ? { moves: "item", values: true, purchases: true } : { moves: "none", values: false, purchases: false };
      if (kind === "detail" || kind === "profit") return { moves: "all", values: false, purchases: false };
      return { moves: "all", values: true, purchases: true };
    } },
  };
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, require: name => {
    assert.ok(name in deps, "Unexpected dependency " + name); return deps[name];
  }, Date, console });
  return { run: (kind = "summary", to = "2026-10-15", from = "2026-10-01") => module.exports.stockReport({ kind, from, to }), queries, permissionChecks: () => permissionChecks };
}
const move = (type, quantity, day, unit_cost = 0) => ({ id: `${type}-${day}`, item_id: "item", type, quantity, move_date: day, unit_cost });

for (const method of ["FIFO", "MOVING_AVERAGE"]) {
  for (const kind of ["summary", "valuation"]) {
    test(`${method} ${kind}: sales without stock show -10, including zero-cost items`, async () => {
      const f = fixture(method, { moves: [move("OUT", 10, "2026-10-15")] });
      const r = await f.run(kind);
      assert.equal(r.rows[0][3], "-10");
      assert.equal(r.rows[0][4], "0.00");
      assert.equal(r.rows[0][5], "0.0000");
      assert.equal(f.permissionChecks(), 1);
    });
  }
  test(`${method}: overselling, partial replenishment and as-of dates retain signed quantities`, async () => {
    const f = fixture(method, { moves: [move("IN", 5, "2026-09-20", 10), move("OUT", 7, "2026-10-01"), move("IN", 1, "2026-10-10", 10), move("IN", 4, "2026-10-20", 10)], qty: 3 });
    assert.equal((await f.run("summary", "2026-10-05" )).rows[0][3], "-2");
    const partial = await f.run();
    assert.equal(partial.rows[0][3], "-1");
    assert.equal(partial.rows[0][4], "0.00");
    assert.equal((await f.run("summary", "2026-10-21")).rows[0][3], "3");
    assert.equal((await f.run("valuation", "2026-09-01")).rows[0][3], "0", "Do not substitute today's master quantity before the first movement");
  });
  test(`${method}: value-only rows leave quantity unchanged and ordinary valuation stays intact`, async () => {
    const f = fixture(method, { moves: [move("IN", 5, "2026-10-01", 10), move("OUT", 2, "2026-10-02")], values: [{ id: "v", item_id: "item", event_date: "2026-10-03", amount: 6 }], qty: 3 });
    const r = await f.run();
    assert.equal(r.rows[0][3], "3");
    assert.equal(r.rows[0][4], "36.00");
    assert.equal(r.rows[0][5], "12.0000");
  });
}
test("moving-average history keeps the opening average and skips a later day", async () => {
  const f = fixture("FIFO", {
    moves: [
      move("IN", 10, "2026-09-20", 10),
      move("IN", 10, "2026-10-01", 20),
      move("OUT", 4, "2026-10-02"),
      { ...move("IN", 100, "2026-10-20", 1), item_id: "other" },
    ],
    values: [{ id: "v", item_id: "item", event_date: "2026-10-03", amount: 8 }],
  });
  const r = await f.run("average");
  const want = [
    ["2026-10-01", "FL-0005", "20", "15.0000", ""],
    ["2026-10-02", "FL-0005", "16", "15.0000", ""],
    ["2026-10-03", "FL-0005", "16", "15.5000", "Value adjustment"],
  ];
  assert.equal(r.rows.length, want.length);
  want.forEach((row, index) => assert.deepEqual([...r.rows[index]], row));
  assert.match(r.note, /not the posting method/);
});
test("legacy item without movement history retains the saved negative quantity", async () => {
  assert.equal((await fixture("FIFO").run()).rows[0][3], "-10");
});
test("report permission is still checked before reading stock", async () => {
  const f = fixture("FIFO", { denied: true });
  await assert.rejects(f.run(), /Permission denied/);
  assert.equal(f.queries.length, 0);
});
