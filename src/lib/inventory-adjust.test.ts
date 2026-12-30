import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { hashPassword } from "./password.ts";
import { replayStock } from "./stock-cost.ts";
import { planAdjustment, type PlanInput, type PlanLineInput } from "./inventory-adjust-model.ts";
import { deleteInventoryAdjustment, ensureAdjustTables, postInventoryAdjustment } from "./inventory-adjust-post.ts";
import { applyStockIn, applyStockOut } from "./stock.ts";
import type { Sql } from "./db.ts";
import { quickAdjustDraft } from "./quick-adjust.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

function line(over: Partial<PlanLineInput> = {}): PlanLineInput {
  return {
    itemId: "item-1",
    code: "RM1",
    name: "Material",
    kind: "INVENTORY",
    isService: false,
    active: true,
    baseUnit: "NOS",
    enteredUnit: "NOS",
    factor: 1,
    factorError: "",
    enteredQty: 10,
    snapshotBase: 10,
    onHand: 10,
    carryingUnit: 12,
    carryingValue: 120,
    layers: [],
    targetValue: null,
    receiveUnitCost: null,
    accountCode: "11020",
    jobId: "",
    hasLater: false,
    ...over,
  };
}

function draft(over: Partial<PlanInput> = {}, row?: Partial<PlanLineInput>): PlanInput {
  return {
    date: "2026-10-03",
    today: "2026-10-03",
    mode: "QUANTITY",
    purpose: "COMPANY_USE",
    qtyEntry: "ISSUE",
    inventoryCode: "3000",
    headerAccount: "11020",
    customerId: "",
    jobId: "",
    memo: "Used in the workshop",
    taxDecision: "no_deemed_supply",
    taxNote: "Own use in taxable production, not a gift",
    taxRef: "",
    acknowledgeZero: false,
    blockNegative: true,
    method: "MOVING_AVERAGE",
    lines: [line(row)],
    ...over,
  };
}

test("company use issues at carrying cost and does not invent revenue", () => {
  const plan = planAdjustment(draft({}, { enteredQty: 10, snapshotBase: 10 }));
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.lines[0].baseDelta, -10);
  assert.equal(plan.lines[0].valueChange, -120);
  assert.equal(plan.journal.some((row) => row.code === "11020" && row.debit === 120), true);
  assert.equal(plan.journal.some((row) => row.code === "3000" && row.credit === 120), true);
  assert.equal(plan.journal.some((row) => row.code === "2000" || row.code === "10000"), false);
});

test("RO production credits inventory and debits the chosen WIP account", () => {
  const plan = planAdjustment(draft({ purpose: "RO_WIP", headerAccount: "13000", taxDecision: "", taxNote: "" }, { accountCode: "13000", enteredQty: 1, onHand: 5, carryingUnit: 1000, carryingValue: 5000, snapshotBase: 5 }));
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.lines[0].valueChange, -1000);
  assert.equal(plan.journal.some((row) => row.code === "13000" && row.debit === 1000), true);
  assert.equal(plan.lines[0].jobId, "");
});

test("free supply keeps the customer off the journal until VAT is reviewed", () => {
  const blocked = planAdjustment(draft({ purpose: "FREE_SUPPLY", customerId: "c1", taxDecision: "", taxNote: "", taxRef: "" }));
  assert.equal(blocked.ok, false);
  const plan = planAdjustment(draft({ purpose: "FREE_SUPPLY", customerId: "c1" }));
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.journal.some((row) => row.code === "2000"), false);
});

test("FIFO and moving average issue the specification quantities", () => {
  const layers = [
    { id: "a", qty: 5, unitCost: 10, value: 50, date: "2026-01-01", seq: 1 },
    { id: "b", qty: 5, unitCost: 12, value: 60, date: "2026-01-02", seq: 2 },
  ];
  const fifo = planAdjustment(draft({ method: "FIFO", purpose: "SHORTAGE", taxDecision: "", taxNote: "" }, {
    onHand: 10, carryingUnit: 11, carryingValue: 110, enteredQty: 7, snapshotBase: 10, layers,
  }));
  const avg = planAdjustment(draft({ method: "MOVING_AVERAGE", purpose: "SHORTAGE", taxDecision: "", taxNote: "" }, {
    onHand: 10, carryingUnit: 11, carryingValue: 110, enteredQty: 7, snapshotBase: 10,
  }));
  assert.equal(fifo.ok && fifo.lines[0].qtyCost, -74);
  assert.equal(fifo.ok && fifo.lines[0].afterQty, 3);
  assert.equal(fifo.ok && fifo.lines[0].afterValue, 36);
  assert.equal(avg.ok && avg.lines[0].qtyCost, -77);
  assert.equal(avg.ok && avg.lines[0].afterQty, 3);
  assert.equal(avg.ok && avg.lines[0].afterValue, 33);
});

test("a carton factor is snapshotted in base units", () => {
  const plan = planAdjustment(draft({}, { enteredUnit: "CTN", factor: 10, enteredQty: 2, onHand: 50, carryingValue: 600, carryingUnit: 12, snapshotBase: 50 }));
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.lines[0].baseDelta, -20);
  assert.equal(plan.lines[0].factor, 10);
});

test("a stale physical count is refused", () => {
  const plan = planAdjustment(draft({ qtyEntry: "COUNT" }, { enteredQty: 8, snapshotBase: 10, onHand: 7, carryingValue: 84 }));
  assert.equal(plan.ok, false);
  if (plan.ok) return;
  assert.match(plan.error, /Refresh the count/);
});

test("value write-down does not change quantity and an upward revaluation is blocked", () => {
  const down = planAdjustment(draft({ mode: "VALUE", purpose: "WRITE_DOWN", taxDecision: "", taxNote: "" }, { targetValue: 100, enteredQty: 0 }));
  assert.equal(down.ok, true);
  if (!down.ok) return;
  assert.equal(down.lines[0].baseDelta, 0);
  assert.equal(down.lines[0].afterQty, 10);
  assert.equal(down.lines[0].residual, -20);
  assert.equal(down.lines[0].valueChange, -20);
  const up = planAdjustment(draft({ mode: "VALUE", purpose: "WRITE_DOWN", taxDecision: "", taxNote: "" }, { targetValue: 200, enteredQty: 0 }));
  assert.equal(up.ok, false);
});

test("combined mode keeps the quantity cost and the value residual apart", () => {
  const plan = planAdjustment(draft({ mode: "BOTH", purpose: "VALUE_CORRECTION", taxDecision: "", taxNote: "" }, {
    enteredQty: 2, onHand: 10, carryingValue: 120, carryingUnit: 12, snapshotBase: 10, targetValue: 90,
  }));
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.lines[0].qtyCost, -24);
  assert.equal(plan.lines[0].residual, -6);
  assert.equal(plan.lines[0].afterQty, 8);
  assert.equal(plan.lines[0].afterValue, 90);
  assert.equal(plan.journal.filter((row) => row.code === "11020").reduce((sum, row) => sum + row.debit, 0), 30);
});

test("service items, short stock, zero change and backdated dependency are refused", () => {
  assert.equal(planAdjustment(draft({}, { isService: true, kind: "SERVICE" })).ok, false);
  assert.equal(planAdjustment(draft({}, { kind: "NONSTOCK" })).ok, false);
  assert.equal(planAdjustment(draft({}, { enteredQty: 11, onHand: 10, carryingValue: 120, snapshotBase: 10 })).ok, false);
  assert.equal(planAdjustment(draft({}, { enteredQty: 0 })).ok, false);
  const back = planAdjustment(draft({ date: "2026-10-01" }, { hasLater: true }));
  assert.equal(back.ok, false);
  if (back.ok) return;
  assert.match(back.error, /backdated/i);
});

test("replay includes a value-only event without changing quantity", () => {
  const replay = replayStock("FIFO", [
    { kind: "in", id: "a", date: "2026-01-01", seq: 1, qty: 10, unitCost: 12 },
    { kind: "value", id: "v", date: "2026-01-02", seq: 2, amount: -20 },
  ]);
  assert.equal(replay.qty, 10);
  assert.equal(replay.value, 100);
});

function asSql(db: PGlite): Sql {
  const query = async <T>(text: string, params: unknown[] = []): Promise<T[]> => {
    const result = await db.query<T>(text, params);
    return result.rows;
  };
  return Object.assign(
    async <T>(_strings: TemplateStringsArray, ..._values: unknown[]): Promise<T[]> => {
      throw new Error("Adjustment tests use query(), not a tagged template.");
    },
    { query },
  );
}

async function books(method = "MOVING_AVERAGE") {
  const db = new PGlite();
  await db.exec(`
    create table settings (id text primary key, company_name text not null default 'Test', next_voucher_no integer not null default 1, negative_stock_block boolean not null default true, stock_valuation_method text, module_flags text default '{}', hi_sec_pin text);
    create table items (id text primary key, code text, name text not null, unit text not null default 'NOS', stock_qty double precision not null default 0, cost_price double precision not null default 0, is_service boolean not null default false, item_kind text not null default 'INVENTORY', is_active boolean not null default true);
    create table accounts (id text primary key, code text not null unique, name text not null, type text not null);
    create table vouchers (id text primary key, entry_no integer not null, voucher_date date not null, voucher_type text not null, ref_no text, narration text, source_type text, source_id text, created_by text, created_at timestamptz default now(), reversal_of text, reversed_by text, status text, journal_kind text, version integer, replacement_of text, replaced_by text, reversal_reason text);
    create table voucher_lines (id text primary key, voucher_id text not null, account_id text, account_code text not null, account_name text not null, debit double precision not null default 0, credit double precision not null default 0, narration text, party_type text, party_id text, party_name text, cheque_no text, cheque_date text, job_id text);
    create table stock_movements (id text primary key, item_id text not null, type text not null, quantity double precision not null default 0, reference text, remarks text, move_date date not null, unit_cost double precision, source_type text, source_id text, cost_amount double precision, created_at timestamptz default now());
    create table customers (id text primary key, name text not null, balance double precision not null default 0);
    create table suppliers (id text primary key, name text not null, balance double precision not null default 0);
    create table invoices (id text primary key);
    create table credit_notes (id text primary key, invoice_id text);
    create table staff_users (id text primary key, user_id text not null, username text, name text not null, email text, role text not null, permissions text not null default '{}', is_active boolean not null default true);
    create table audit_logs (id text primary key, user_id text, user_name text, action text not null, entity_type text not null, entity_id text, entity_no text, customer_id text, customer_name text, amount double precision, old_data text, new_data text, notes text, created_at timestamptz default now());
    insert into settings (id, stock_valuation_method) values ('company', '${method}');
    insert into accounts (id, code, name, type) values ('a3000','3000','Inventory','ASSET'), ('a11020','11020','Consumption','EXPENSE'), ('a13000','13000','WIP','ASSET');
    insert into items (id, code, name, stock_qty, cost_price) values ('item-1','RM1','Material',10,12);
    insert into customers (id, name, balance) values ('c1','Walk in',50);
    insert into staff_users (id, user_id, name, role) values ('s1','u1','Admin','ADMIN');
  `);
  return asSql(db);
}

const staff = { id: "s1", user_id: "u1", username: "admin", name: "Admin", email: null, role: "ADMIN", permissions: "{}", is_active: true };

function issue(over: Record<string, unknown> = {}) {
  return {
    clientRequestId: `req-${Math.random()}`,
    date: "2026-10-03",
    mode: "QUANTITY" as const,
    purpose: "COMPANY_USE" as const,
    qtyEntry: "ISSUE" as const,
    accountCode: "11020",
    memo: "Workshop use",
    taxDecision: "no_deemed_supply",
    taxNote: "Own use in taxable production, not a gift",
    lines: [{ itemId: "item-1", enteredQty: 10, snapshotBase: 10, enteredUnit: "NOS" }],
    ...over,
  };
}

test("a posted adjustment updates stock and the ledger together, and a retry does not post twice", async () => {
  const sql = await books();
  const body = issue({ clientRequestId: "same-request" });
  const first = await postInventoryAdjustment(sql, body, staff);
  const second = await postInventoryAdjustment(sql, body, staff);
  assert.equal(first.created, true);
  assert.equal(second.id, first.id);
  const item = await sql.query<{ stock_qty: number; cost_price: number }>("select stock_qty, cost_price from items where id = 'item-1'");
  assert.equal(Number(item[0].stock_qty), 0);
  const lines = await sql.query<{ debit: number; credit: number; account_code: string }>(
    "select account_code, debit, credit from voucher_lines",
  );
  const debit = lines.reduce((sum, row) => sum + Number(row.debit), 0);
  const credit = lines.reduce((sum, row) => sum + Number(row.credit), 0);
  assert.equal(debit, 120);
  assert.equal(credit, 120);
  assert.equal(lines.filter((row) => row.account_code === "3000").reduce((sum, row) => sum + Number(row.credit), 0), 120);
  const docs = await sql.query<{ n: number }>("select count(*)::int as n from inventory_adjustments");
  assert.equal(Number(docs[0].n), 1);
});

test("a failure on the second item leaves no stock and no journal", async () => {
  const sql = await books();
  await ensureAdjustTables(sql);
  await sql.query("insert into items (id, code, name, stock_qty, cost_price) values ('item-2','RM2','Second',4,5)");
  let updates = 0;
  const wrapped: Sql = Object.assign(
    async () => {
      throw new Error("Adjustment tests use query(), not a tagged template.");
    },
    {
      query: async <T,>(text: string, params: unknown[] = []) => {
        if (/stock_qty = stock_qty -/.test(text)) {
          updates += 1;
          if (updates === 2) throw new Error("forced stop");
        }
        return sql.query<T>(text, params);
      },
    },
  );
  await assert.rejects(
    () => postInventoryAdjustment(wrapped, issue({
      lines: [
        { itemId: "item-1", enteredQty: 1, snapshotBase: 10, enteredUnit: "NOS" },
        { itemId: "item-2", enteredQty: 1, snapshotBase: 4, enteredUnit: "NOS" },
      ],
    }), staff),
    /forced stop/,
  );
  const item = await sql.query<{ stock_qty: number }>("select stock_qty from items where id = 'item-1'");
  const vouchers = await sql.query<{ n: number }>("select count(*)::int as n from vouchers");
  const headers = await sql.query<{ n: number }>("select count(*)::int as n from inventory_adjustments");
  assert.equal(Number(item[0].stock_qty), 10);
  assert.equal(Number(vouchers[0].n), 0);
  assert.equal(Number(headers[0].n), 0);
});

test("FIFO layers, a value write-down, a free issue and delete obey the books", async () => {
  const sql = await books("FIFO");
  await sql.query("update items set stock_qty = 0, cost_price = 0 where id = 'item-1'");
  await applyStockIn(sql, "item-1", 5, 10, "P1", "2026-01-01", "Purchase", true, { sourceType: "Purchase", sourceId: "p1" });
  await applyStockIn(sql, "item-1", 5, 12, "P2", "2026-01-02", "Purchase", true, { sourceType: "Purchase", sourceId: "p2" });
  const posted = await postInventoryAdjustment(sql, issue({
    purpose: "SHORTAGE",
    taxDecision: "",
    taxNote: "",
    lines: [{ itemId: "item-1", enteredQty: 7, snapshotBase: 10, enteredUnit: "NOS" }],
  }), staff);
  const item = await sql.query<{ stock_qty: number }>("select stock_qty from items where id = 'item-1'");
  const layers = await sql.query<{ qty_left: number; value_left: number }>("select qty_left, value_left from stock_layers where item_id = 'item-1' and qty_left > 0");
  assert.equal(Number(item[0].stock_qty), 3);
  assert.equal(layers.reduce((sum, row) => sum + Number(row.value_left), 0), 36);
  const credit = await sql.query<{ credit: number }>("select credit from voucher_lines where account_code = '3000' and credit > 0");
  assert.equal(Number(credit[0].credit), 74);

  await postInventoryAdjustment(sql, {
    ...issue({ purpose: "WRITE_DOWN", mode: "VALUE", taxDecision: "", taxNote: "", clientRequestId: "wd-1" }),
    lines: [{ itemId: "item-1", enteredQty: 0, snapshotBase: 3, enteredUnit: "NOS", targetValue: 30 }],
  }, staff);
  const after = await sql.query<{ stock_qty: number; cost_price: number }>("select stock_qty, cost_price from items where id = 'item-1'");
  assert.equal(Number(after[0].stock_qty), 3);
  const value = await sql.query<{ value: number }>("select coalesce(sum(value_left),0) as value from stock_layers where item_id = 'item-1' and qty_left > 0");
  assert.equal(Number(value[0].value), 30);

  const customerBefore = await sql.query<{ balance: number }>("select balance from customers where id = 'c1'");
  const free = await postInventoryAdjustment(sql, issue({
    purpose: "FREE_SUPPLY",
    customerId: "c1",
    lines: [{ itemId: "item-1", enteredQty: 1, snapshotBase: 3, enteredUnit: "NOS" }],
  }), staff);
  const customerAfter = await sql.query<{ balance: number }>("select balance from customers where id = 'c1'");
  assert.equal(Number(customerAfter[0].balance), Number(customerBefore[0].balance));

  await sql.query("update settings set hi_sec_pin = $1 where id = 'company'", [await hashPassword("2468")]);
  await assert.rejects(() => deleteInventoryAdjustment(sql, "u1", free.id, "0000"), /Wrong Hi-Sec PIN/);
  const still = await sql.query<{ stock_qty: number }>("select stock_qty from items where id = 'item-1'");
  await assert.rejects(() => deleteInventoryAdjustment(sql, "u1", posted.id, "2468"), /Only the latest adjustment can be deleted/);
  assert.equal(Number((await sql.query<{ stock_qty: number }>("select stock_qty from items where id = 'item-1'"))[0].stock_qty), Number(still[0].stock_qty));
  await deleteInventoryAdjustment(sql, "u1", free.id, "2468");
  const restored = await sql.query<{ stock_qty: number }>("select stock_qty from items where id = 'item-1'");
  assert.equal(Number(restored[0].stock_qty), Number(still[0].stock_qty) + 1);
  const live = await sql.query<{ n: number }>(
    "select count(*)::int as n from vouchers where source_id = $1 and coalesce(reversed_by, '') = '' and coalesce(reversal_of, '') = ''",
    [free.id],
  );
  assert.equal(Number(live[0].n), 0);
  // Fix 443: the SuperAdmin has no staff_users row; the action passes the user requireHiSec already checked.
  const superAdmin = { ...staff, id: "super", user_id: "superadmin-no-row", name: "SuperAdmin", role: "SUPERADMIN" };
  await deleteInventoryAdjustment(sql, "superadmin-no-row", (await sql.query<{ id: string }>(
    "select id from inventory_adjustments where status = 'POSTED' order by alloc_seq desc nulls last, created_at desc limit 1",
  ))[0].id, "", superAdmin as typeof staff);
  const left = await sql.query<{ n: number }>("select count(*)::int as n from inventory_adjustments where status = 'DELETED'");
  assert.equal(Number(left[0].n), 2);
});

test("the server gate requires inventory permission and a Hi-Sec PIN", () => {
  const src = readFileSync(join(ROOT, "src/lib/server/inventory-adjust.ts"), "utf8");
  assert.match(src, /requireModule\(sql, context\.userId, "inventory"/);
  assert.match(src, /requireHiSec/);
  assert.match(readFileSync(join(ROOT, "src/lib/inventory-adjust-post.ts"), "utf8"), /deleteInventoryAdjustment/);
});

test("an account-only edit moves the journal and does not restock", async () => {
  const sql = await books();
  const posted = await postInventoryAdjustment(sql, issue(), staff);
  const beforeMoves = await sql.query<{ n: number }>("select count(*)::int as n from stock_movements");
  const edited = await postInventoryAdjustment(sql, issue({
    id: posted.id,
    accountCode: "13000",
    lines: [{ itemId: "item-1", enteredQty: 10, snapshotBase: 10, enteredUnit: "NOS", accountCode: "13000" }],
  }), staff);
  assert.equal(edited.reference, posted.reference);
  const item = await sql.query<{ stock_qty: number }>("select stock_qty from items where id = 'item-1'");
  assert.equal(Number(item[0].stock_qty), 0);
  const afterMoves = await sql.query<{ n: number }>("select count(*)::int as n from stock_movements");
  assert.equal(Number(afterMoves[0].n), Number(beforeMoves[0].n));
  const live = await sql.query<{ account_code: string; debit: number }>(
    `select l.account_code, l.debit
     from voucher_lines l join vouchers v on v.id = l.voucher_id
     where v.source_id = $1 and coalesce(v.reversed_by, '') = '' and coalesce(v.reversal_of, '') = '' and l.debit > 0`,
    [posted.id],
  );
  assert.equal(live.length, 1);
  assert.equal(live[0].account_code, "13000");
  assert.equal(Number(live[0].debit), 120);
  const header = await sql.query<{ account_code: string }>("select account_code from inventory_adjustments where id = $1", [posted.id]);
  const line = await sql.query<{ account_code: string }>("select account_code from inventory_adjustment_lines where adjustment_id = $1", [posted.id]);
  assert.equal(header[0].account_code, "13000");
  assert.equal(line[0].account_code, "13000");
});

test("only the latest adjustment can be deleted and its number is reused", async () => {
  const sql = await books();
  await sql.query("update items set stock_qty = 10, cost_price = 12 where id = 'item-1'");
  const first = await postInventoryAdjustment(sql, issue({
    lines: [{ itemId: "item-1", enteredQty: 1, snapshotBase: 10, enteredUnit: "NOS" }],
  }), staff);
  const second = await postInventoryAdjustment(sql, issue({
    clientRequestId: "second-adj",
    lines: [{ itemId: "item-1", enteredQty: 1, snapshotBase: 9, enteredUnit: "NOS" }],
  }), staff);
  await sql.query("update settings set hi_sec_pin = $1 where id = 'company'", [await hashPassword("2468")]);
  await assert.rejects(() => deleteInventoryAdjustment(sql, "u1", first.id, "2468"), /Only the latest adjustment can be deleted/);
  await deleteInventoryAdjustment(sql, "u1", second.id, "2468");
  const third = await postInventoryAdjustment(sql, issue({
    clientRequestId: "third-adj",
    lines: [{ itemId: "item-1", enteredQty: 1, snapshotBase: 9, enteredUnit: "NOS" }],
  }), staff);
  assert.equal(third.reference, second.reference);
  assert.notEqual(third.id, second.id);
  const active = await sql.query<{ n: number }>("select count(*)::int as n from inventory_adjustments where status = 'POSTED' and reference_no = $1", [second.reference]);
  assert.equal(Number(active[0].n), 1);
});

test("FIFO takes the older purchase first even when the clock wraps between two same-day purchases", async () => {
  const sql = await books("FIFO");
  await sql.query("update items set stock_qty = 0, cost_price = 0 where id = 'item-1'");
  const realNow = Date.now;
  try {
    // 999,999,000 ms and 1,000,001,000 ms: the old sequence (clock modulo 1,000,000) gave 999000 then 1000
    Date.now = () => 999_999_000;
    await applyStockIn(sql, "item-1", 5, 10, "P1", "2026-01-01", "Purchase", true, { sourceType: "Purchase", sourceId: "p1" });
    Date.now = () => 1_000_001_000;
    await applyStockIn(sql, "item-1", 5, 20, "P2", "2026-01-01", "Purchase", true, { sourceType: "Purchase", sourceId: "p2" });
  } finally {
    Date.now = realNow;
  }
  const order = await sql.query<{ source_ref: string; seq: number }>("select source_ref, seq from stock_layers where item_id = 'item-1' order by layer_date, seq, id");
  assert.deepEqual(order.map((row) => row.source_ref), ["P1", "P2"], "the older purchase sorts first");
  assert.ok(Number(order[1].seq) > Number(order[0].seq));
  const cost = await applyStockOut(sql, "item-1", 5, "S1", "2026-01-02", "Sale", { sourceType: "Invoice", sourceId: "s1" });
  assert.equal(cost, 50, "5 units issued cost the older purchase (10 each), not the newer one (20 each)");
});

test("wiring: the FIFO layer sequence is the item's highest plus one, never the clock", () => {
  const stock = readFileSync(join(ROOT, "src/lib/stock.ts"), "utf8");
  assert.doesNotMatch(stock, /Date\.now\(\) % 1000000/);
  assert.match(stock, /select coalesce\(max\(seq\), 0\) \+ 1 from stock_layers where item_id = \$2/);
});

test("Fix 445: quick adjustment reduces or adds stock against 12000 Cost of Goods Sold", async () => {
  const sql = await books();
  await sql.query("insert into accounts (id, code, name, type) values ('a12000','12000','Cost of Goods Sold','EXPENSE')");
  const item = { id: "item-1", unit: "NOS", onHand: 10 };
  const reduce = await postInventoryAdjustment(sql, quickAdjustDraft({ item, direction: "REDUCE", qty: 4, unitCost: 0, date: "2026-10-03", note: "counted", requestId: "q1" }), staff);
  assert.equal(reduce.created, true);
  let qty = await sql.query<{ stock_qty: number }>("select stock_qty from items where id = 'item-1'");
  assert.equal(Number(qty[0].stock_qty), 6);
  let lines = await sql.query<{ account_code: string; debit: number; credit: number }>("select account_code, debit, credit from voucher_lines order by account_code");
  assert.deepEqual(lines.map((l) => [l.account_code, Number(l.debit), Number(l.credit)]), [["12000", 48, 0], ["3000", 0, 48]]);
  await postInventoryAdjustment(sql, quickAdjustDraft({ item: { ...item, onHand: 6 }, direction: "ADD", qty: 2, unitCost: 12, date: "2026-10-03", note: "", requestId: "q2" }), staff);
  qty = await sql.query<{ stock_qty: number }>("select stock_qty from items where id = 'item-1'");
  assert.equal(Number(qty[0].stock_qty), 8);
  lines = await sql.query<{ account_code: string; debit: number; credit: number }>("select account_code, sum(debit) as debit, sum(credit) as credit from voucher_lines group by account_code order by account_code");
  assert.deepEqual(lines.map((l) => [l.account_code, Number(l.debit), Number(l.credit)]), [["12000", 48, 24], ["3000", 24, 48]]);
  assert.throws(() => quickAdjustDraft({ item, direction: "ADD", qty: 1, unitCost: 0, date: "2026-10-03", note: "", requestId: "q3" }), /cost per unit/);
  assert.throws(() => quickAdjustDraft({ item, direction: "REDUCE", qty: 0, unitCost: 0, date: "2026-10-03", note: "", requestId: "q4" }), /quantity/);
  const page = readFileSync(join(ROOT, "src/routes/_authed/inventory-adjustments.tsx"), "utf8");
  assert.match(page, /Quick adjust/);
  assert.match(page, /<QuickAdjustDialog/);
});
