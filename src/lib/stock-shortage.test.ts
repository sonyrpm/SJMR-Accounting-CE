import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test, { afterEach } from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { applyStockIn, applyStockOut, reverseStockRef } from "./stock.ts";
import { AC } from "./journal.ts";
import { planSettlement, postLegacyReconciliation, replayHistory, scanLegacyShortages, type HistMove, type OpenShortage } from "./stock-shortage.ts";

// Keep disposable database lifetimes bounded to the test that created them.
const testDatabases = new Set<PGlite>();
function testDatabase() {
  const db = new PGlite();
  testDatabases.add(db);
  return db;
}
afterEach(async () => {
  const databases = [...testDatabases];
  testDatabases.clear();
  const results = await Promise.allSettled(databases.map((db) => db.close()));
  const errors: unknown[] = [];
  for (const result of results) if (result.status === "rejected") errors.push(result.reason);
  if (errors.length) throw new AggregateError(errors, "Test database cleanup failed");
});

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

/** The real schema (every migration), one company, the two accounts the correction uses, and one stock item. */
async function books(method: "FIFO" | "MOVING_AVERAGE") {
  const db = testDatabase();
  const dir = join(ROOT, "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, file), "utf8"));
  const sql = { async query<T>(text: string, params: unknown[] = []): Promise<T[]> { return (await db.query<T>(text, params)).rows; } } as unknown as Sql;
  await db.query("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
  await db.query("update settings set stock_valuation_method = $1 where id = 'company'", [method]).catch(async () => {
    await db.query("alter table settings add column if not exists stock_valuation_method text");
    await db.query("update settings set stock_valuation_method = $1 where id = 'company'", [method]);
  });
  for (const [code, name, type] of [[AC.COGS, "Cost of sales", "EXPENSE"], [AC.INVENTORY, "Inventory", "ASSET"]]) {
    await db.query("insert into accounts (id, code, name, type, is_active) values ($1,$2,$3,$4,true) on conflict do nothing", [`a-${code}`, code, name, type]);
  }
  await db.query("insert into items (id, name, unit, cost_price, stock_qty, is_service) values ('it1', 'Pump', 'NOS', 0, 0, false)");
  await db.query("insert into items (id, name, unit, cost_price, stock_qty, is_service) values ('sv1', 'Service', 'NOS', 0, 0, true)");
  return { db, sql };
}

const sell = (sql: Sql, qty: number, no: string, date = "2026-10-13", item = "it1", block = false) =>
  applyStockOut(sql, item, qty, no, date, "Tax invoice", { sourceType: "Tax invoice", sourceId: `inv-${no}`, trackShortage: true, blockNegative: block });
const buy = (sql: Sql, qty: number, unit: number, no: string, date = "2026-10-14", item = "it1") =>
  applyStockIn(sql, item, qty, unit, no, date, "Purchase", true, { sourceType: "Purchase", sourceId: `pur-${no}`, settleShortage: true });

async function item(db: PGlite, id = "it1") {
  const r = await db.query<{ stock_qty: number; cost_price: number }>("select stock_qty, cost_price from items where id = $1", [id]);
  return { qty: Number(r.rows[0]!.stock_qty), cost: Number(r.rows[0]!.cost_price) };
}
async function net(db: PGlite, code: string) {
  const r = await db.query<{ n: number }>("select coalesce(sum(debit - credit), 0)::float as n from voucher_lines where account_code = $1", [code]);
  return Math.round(Number(r.rows[0]!.n) * 100) / 100;
}
async function balanced(db: PGlite) {
  const r = await db.query<{ d: number; c: number }>("select coalesce(sum(debit),0)::float as d, coalesce(sum(credit),0)::float as c from voucher_lines");
  return Math.abs(Number(r.rows[0]!.d) - Number(r.rows[0]!.c)) < 0.005;
}
const shortages = async (db: PGlite) => (await db.query<{ qty_short: number; qty_open: number; unit_cost: number; source_ref: string }>("select * from stock_shortages order by created_at, id")).rows;

for (const method of ["MOVING_AVERAGE", "FIFO"] as const) {
  test(`${method}: a sale before any stock is a shortage; the purchase covers it at its real cost with a posted adjustment`, async () => {
    const { db, sql } = await books(method);
    const cost = await sell(sql, 1, "I1");
    assert.equal(cost, 0, "no cost is known, so the sale carries none");
    let rows = await shortages(db);
    assert.equal(rows.length, 1);
    assert.equal(Number(rows[0]!.qty_open), 1);
    assert.equal((await item(db)).qty, -1);
    await buy(sql, 5, 60, "P1");
    rows = await shortages(db);
    assert.equal(Number(rows[0]!.qty_open), 0, "settled");
    assert.equal(await net(db, AC.COGS), 60, "cost of sales 60 posted by the adjustment");
    assert.equal(await net(db, AC.INVENTORY), -60, "inventory credited 60");
    assert.ok(await balanced(db));
    const v = await db.query<{ source_type: string; narration: string }>("select source_type, narration from vouchers");
    assert.equal(v.rows.length, 1);
    assert.equal(v.rows[0]!.source_type, "CostReconciliation");
    assert.match(v.rows[0]!.narration, /I1/);
    assert.match(v.rows[0]!.narration, /P1/);
    const now = await item(db);
    assert.equal(now.qty, 4);
    assert.equal(now.cost, 60, "the average is not inflated by the negative quantity");
    const move = await db.query<{ cost_amount: number; unit_cost: number }>("select cost_amount, unit_cost from stock_movements where type = 'OUT'");
    assert.equal(Number(move.rows[0]!.cost_amount), 60, "the sale's stock movement carries the final cost");
    if (method === "FIFO") {
      const layers = await db.query<{ qty_left: number; value_left: number }>("select qty_left, value_left from stock_layers where qty_left > 0");
      assert.equal(layers.rows.length, 1);
      assert.equal(Number(layers.rows[0]!.qty_left), 4);
      assert.equal(Number(layers.rows[0]!.value_left), 240);
    }
    // Inventory in the ledger (purchase 300 would be posted by the purchase journal) minus the adjustment equals the valuation
    assert.equal(300 + (await net(db, AC.INVENTORY)), now.qty * now.cost, "ledger inventory = stock valuation");
  });

  test(`${method}: partial cover leaves the rest open, a later purchase settles it, oldest sale first`, async () => {
    const { db, sql } = await books(method);
    await sell(sql, 3, "I1", "2026-10-10");
    await sell(sql, 2, "I2", "2026-10-11");
    await buy(sql, 4, 60, "P1", "2026-10-12");
    let rows = await shortages(db);
    assert.deepEqual(rows.map((r) => Number(r.qty_open)), [0, 1], "I1 (3) and one unit of I2 are covered; one unit of I2 stays open");
    assert.equal((await item(db)).qty, -1);
    assert.equal(await net(db, AC.COGS), 240);
    await buy(sql, 6, 70, "P2", "2026-10-15");
    rows = await shortages(db);
    assert.deepEqual(rows.map((r) => Number(r.qty_open)), [0, 0]);
    assert.equal(await net(db, AC.COGS), 240 + 70);
    assert.equal((await item(db)).qty, 5);
    assert.ok(await balanced(db));
  });

  test(`${method}: a last known cost is the provisional cost and the difference is posted either way`, async () => {
    const { db, sql } = await books(method);
    await buy(sql, 1, 50, "P0", "2026-10-01");
    const cost = await sell(sql, 2, "I1", "2026-10-02");
    assert.equal(cost, 100, "one unit from stock at 50, the missing unit at the last known cost 50");
    assert.equal(Number((await shortages(db))[0]!.unit_cost), 50);
    await buy(sql, 3, 45, "P1", "2026-10-03");
    assert.equal(await net(db, AC.COGS), -5, "the real cost is lower: cost of sales goes down by 5");
    assert.equal(await net(db, AC.INVENTORY), 5);
    assert.ok(await balanced(db));
  });

  test(`${method}: stock on hand with a cost of 0 (free goods) and services are not shortages`, async () => {
    const { db, sql } = await books(method);
    await buy(sql, 3, 0, "FREE", "2026-10-01");
    await sell(sql, 2, "I1", "2026-10-02");
    await sell(sql, 5, "I2", "2026-10-02", "sv1");
    assert.equal((await shortages(db)).length, 0);
  });

  test(`${method}: a credit note for a sale that still has a shortage cancels it; no stock appears, a later purchase settles nothing`, async () => {
    const { db, sql } = await books(method);
    await sell(sql, 1, "I1");
    await applyStockIn(sql, "it1", 1, 0, "CN1", "2026-10-13", "Credit note return", true, { sourceType: "Credit note", sourceId: "cn-1", cancelShortageOfInvoice: "inv-I1" });
    assert.equal((await item(db)).qty, 0);
    assert.equal(Number((await shortages(db))[0]!.qty_open), 0);
    if (method === "FIFO") assert.equal((await db.query("select 1 from stock_layers where qty_left > 0")).rows.length, 0, "no layer for a unit that never existed");
    await buy(sql, 5, 60, "P1");
    assert.equal(await net(db, AC.COGS), 0, "nothing to reconcile");
    assert.equal((await item(db)).qty, 5);
    // deleting the credit note opens the shortage again, and the stock that arrived meanwhile covers it at once (Fix 932)
    await reverseStockRef(sql, "CN1", "Credit note", "cn-1");
    assert.equal(Number((await shortages(db))[0]!.qty_open), 0);
    assert.equal(await net(db, AC.COGS), 60, "the sold unit costs what the purchase cost");
    assert.deepEqual(await item(db), { qty: 4, cost: 60 });
  });

  test(`${method}: deleting or editing the sale takes the correction back with a reversing entry; the purchase cannot go while the sale stands`, async () => {
    const { db, sql } = await books(method);
    await sell(sql, 1, "I1");
    await buy(sql, 5, 60, "P1");
    assert.equal(await net(db, AC.COGS), 60);
    await assert.rejects(() => reverseStockRef(sql, "P1", "Purchase", "pur-P1"), /covered a sale made before the stock arrived \(I1\)/);
    assert.equal((await item(db)).qty, 4, "a refused reversal changed nothing");
    await reverseStockRef(sql, "I1", "Tax invoice", "inv-I1");
    assert.equal(await net(db, AC.COGS), 0, "the adjustment is reversed, the history is kept (two vouchers)");
    assert.equal((await db.query("select 1 from vouchers")).rows.length, 2);
    assert.equal((await shortages(db)).length, 0);
    const now = await item(db);
    assert.equal(now.qty, 5);
    assert.equal(now.cost, 60);
    if (method === "FIFO") assert.equal(Number((await db.query<{ q: number }>("select sum(qty_left)::float as q from stock_layers")).rows[0]!.q), 5, "the layer is whole again");
    // the same sale again, now with stock on hand: costed from stock, no shortage
    assert.equal(await sell(sql, 1, "I1"), 60);
    assert.equal((await shortages(db)).length, 0);
    // and now the purchase may be reversed again after the sale is gone
    await reverseStockRef(sql, "I1", "Tax invoice", "inv-I1");
    await reverseStockRef(sql, "P1", "Purchase", "pur-P1");
    assert.ok(await balanced(db));
  });

  test(`${method}: with negative stock blocked, a sale above the quantity on hand is refused and records nothing`, async () => {
    const { db, sql } = await books(method);
    await buy(sql, 2, 60, "P1", "2026-10-01");
    await assert.rejects(() => sell(sql, 3, "I1", "2026-10-02", "it1", true), /Not enough stock for Pump/);
    assert.equal((await shortages(db)).length, 0);
    assert.equal((await item(db)).qty, 2);
    assert.equal(await sell(sql, 2, "I2", "2026-10-02", "it1", true), 120);
  });
}

test("planSettlement covers the oldest sale first, never more than arrived, and dates the correction after both documents", () => {
  const open: OpenShortage[] = [
    { id: "b", itemId: "i", moveId: "m2", ref: "I2", sourceType: "Tax invoice", sourceId: "x2", date: "2026-10-11", qtyOpen: 2, unitCost: 0 },
    { id: "a", itemId: "i", moveId: "m1", ref: "I1", sourceType: "Tax invoice", sourceId: "x1", date: "2026-10-10", qtyOpen: 3, unitCost: 10 },
  ];
  const plan = planSettlement(open, 4, 60, "2026-10-09");
  assert.deepEqual(plan.map((p) => [p.shortageId, p.qty, p.amount, p.provisional, p.adjust, p.date]), [
    ["a", 3, 180, 30, 150, "2026-10-10"],
    ["b", 1, 60, 0, 60, "2026-10-11"],
  ]);
  assert.deepEqual(planSettlement(open, 0, 60, "2026-10-12"), []);
});

test("the two new tables are in the backup, restore and clear lists", () => {
  const dc = readFileSync(join(ROOT, "src/lib/data-class.ts"), "utf8");
  const bs = readFileSync(join(ROOT, "desktop/books-server.mjs"), "utf8");
  const fs = readFileSync(join(ROOT, "desktop/feature-schema.mjs"), "utf8");
  for (const t of ["stock_shortages", "stock_shortage_settles"]) {
    assert.match(dc, new RegExp(`"${t}"`));
    assert.match(bs, new RegExp(`"${t}"`));
    assert.match(fs, new RegExp(`"${t}"`));
  }
});

// Sales saved before Fix 120: no shortage was recorded and the purchase settled nothing.
const legacySell = (sql: Sql, qty: number, no: string, date = "2026-10-13") => applyStockOut(sql, "it1", qty, no, date, "Tax invoice", { sourceType: "Tax invoice", sourceId: `inv-${no}` });
const legacyBuy = (sql: Sql, qty: number, unit: number, no: string, date = "2026-10-14") => applyStockIn(sql, "it1", qty, unit, no, date, "Purchase", true, { sourceType: "Purchase", sourceId: `pur-${no}` });

for (const method of ["MOVING_AVERAGE", "FIFO"] as const) {
  test(`${method}: the scan finds the case (sale before purchase, cost 0) and posting corrects cost of sales, the sale's movement and the stock valuation`, async () => {
    const { db, sql } = await books(method);
    await legacySell(sql, 1, "I1");
    await legacyBuy(sql, 5, 60, "P1");
    assert.equal(await net(db, AC.COGS), 0, "nothing was corrected at the time");
    // What the old rule left in a book saved before this fix: the negative quantity counted as stock, (-1 x 0 + 5 x 60) / 4 = 75.
    if (method === "MOVING_AVERAGE") await db.query("update items set cost_price = 75 where id = 'it1'");
    const { rows } = await scanLegacyShortages(sql, method);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0]!.saleRef, rows[0]!.qtyShort, rows[0]!.qtyCovered, rows[0]!.provisional, rows[0]!.trueCost, rows[0]!.adjust], ["I1", 1, 1, 0, 60, 60]);
    const result = await postLegacyReconciliation(sql, method, [rows[0]!.moveId]);
    assert.deepEqual([result.posted, result.adjust, result.skipped.length], [1, 60, 0]);
    assert.equal(await net(db, AC.COGS), 60);
    assert.equal(await net(db, AC.INVENTORY), -60);
    assert.ok(await balanced(db));
    const now = await item(db);
    assert.equal(now.qty, 4);
    assert.equal(now.cost, 60, "the average is put right");
    assert.equal(300 + (await net(db, AC.INVENTORY)), now.qty * now.cost);
    assert.equal(Number((await db.query<{ c: number }>("select cost_amount::float as c from stock_movements where type = 'OUT'")).rows[0]!.c), 60);
    assert.equal((await scanLegacyShortages(sql, method)).rows.length, 0, "it is not listed again");
    // the sale can now be edited or deleted like a sale made after the fix
    await reverseStockRef(sql, "I1", "Tax invoice", "inv-I1");
    assert.equal(await net(db, AC.COGS), 0);
    assert.equal((await item(db)).qty, 5);
  });

  test(`${method}: the scan leaves out sales that had stock (a quantity the item was created with), tracked sales, and sales a credit note took back`, async () => {
    const { db, sql } = await books(method);
    await db.query("update items set stock_qty = 5, cost_price = 40 where id = 'it1'");
    await legacySell(sql, 3, "I1", "2026-10-01");
    assert.equal((await scanLegacyShortages(sql, method)).rows.length, 0, "5 were on hand without a movement: no shortage");
    await legacySell(sql, 4, "I2", "2026-10-02");
    await sell(sql, 2, "I3", "2026-10-03");
    await applyStockIn(sql, "it1", 3, 0, "CN2", "2026-10-04", "Credit note return", true, { sourceType: "Credit note", sourceId: "cn-2" });
    const scanned = await scanLegacyShortages(sql, method);
    const refs = scanned.rows.map((r) => r.saleRef);
    assert.ok(refs.includes("I2") && !refs.includes("I1") && !refs.includes("I3"), JSON.stringify(refs));
  });

  test(`${method}: a sale that no stock has covered yet is listed with the reason and cannot be corrected`, async () => {
    const { db, sql } = await books(method);
    await legacySell(sql, 2, "I1");
    const { rows } = await scanLegacyShortages(sql, method);
    assert.equal(rows.length, 1);
    assert.match(rows[0]!.problem, /No stock has been received/);
    const result = await postLegacyReconciliation(sql, method, [rows[0]!.moveId]);
    assert.equal(result.posted, 0);
    assert.equal(result.skipped.length, 1);
    assert.equal(await net(db, AC.COGS), 0);
  });
}

test("FIFO: when later sales already used the stock that covered an earlier sale, the correction is refused with a reason and nothing is posted", async () => {
  const { db, sql } = await books("FIFO");
  await legacySell(sql, 1, "I1", "2026-10-10");
  await legacyBuy(sql, 2, 60, "P1", "2026-10-11");
  await sell(sql, 2, "I2", "2026-10-12");
  const { rows } = await scanLegacyShortages(sql, "FIFO");
  const row = rows.find((r) => r.saleRef === "I1")!;
  assert.ok(row);
  const result = await postLegacyReconciliation(sql, "FIFO", [row.moveId]);
  assert.equal(result.posted, 0);
  assert.match(result.skipped[0]!.reason, /already used by later sales/);
  assert.equal(await net(db, AC.COGS), 0);
  assert.equal((await shortages(db)).length, 0);
});

test("replayHistory: oldest sale first, a purchase never covers more than it brought, a credit note cancels its own invoice's shortage", () => {
  const m = (id: string, type: "IN" | "OUT", qty: number, date: string, sourceType: string, sourceId: string, ref: string, unitCost = 0): HistMove =>
    ({ id, type, qty, unitCost, costAmount: qty * unitCost, date, sourceType, sourceId, ref, allocValue: 0 });
  const out = replayHistory(
    [
      m("o1", "OUT", 2, "2026-10-01", "Tax invoice", "x1", "I1"),
      m("o2", "OUT", 3, "2026-10-02", "Tax invoice", "x2", "I2"),
      m("c1", "IN", 1, "2026-10-03", "Credit note", "cn1", "CN1"),
      m("i1", "IN", 3, "2026-10-04", "Purchase", "p1", "P1", 60),
    ],
    { method: "MOVING_AVERAGE", noteInvoice: new Map([["cn1", "x1"]]), tracked: new Set() },
  );
  const [a, b] = out.candidates;
  assert.deepEqual([a!.saleRef, a!.qtyShort, a!.qtyCancelled, a!.qtyCovered], ["I1", 2, 1, 1]);
  assert.deepEqual([b!.saleRef, b!.qtyShort, b!.qtyCovered, b!.covers.map((c) => c.qty)], ["I2", 3, 2, [2]]);
  assert.equal(out.endQty, -2 + -3 + 1 + 3);
});
