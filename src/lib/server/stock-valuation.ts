import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr } from "@/lib/app-db";
import { requireModule, writeAudit } from "@/lib/staff";
import { money } from "@/lib/money";
import { isStockMethod, replayStock, STOCK_ENGINE, type CostEvent, type StockMethod } from "@/lib/stock-cost";
import { ensureStockSchema, stockValuationMethod } from "@/lib/stock";
import { ensureAdjustTables } from "@/lib/inventory-adjust-post";
import { nid } from "@/lib/ids";

type MoveRow = {
  id: string;
  item_id: string;
  type: string;
  quantity: number;
  unit_cost: number;
  move_date: string;
};

async function movements(sql: Awaited<ReturnType<typeof appSql>>) {
  try {
    return await sql.query<MoveRow>(
      `select id, item_id, type, quantity, coalesce(unit_cost, 0) as unit_cost, move_date::text as move_date
       from stock_movements order by move_date, created_at, id`,
    );
  } catch (err) {
    throw new Error(err instanceof Error ? `Stock history could not be read. ${err.message}` : "Stock history could not be read. The preview was not shown.", { cause: err });
  }
}

type ValueRow = { id: string; item_id: string; event_date: string; amount: number };

async function valueRows(sql: Awaited<ReturnType<typeof appSql>>) {
  try {
    return await sql.query<ValueRow>(
      `select id, item_id, event_date::text as event_date, amount
       from stock_value_events order by event_date, created_at, id`,
    );
  } catch (err) {
    throw new Error(err instanceof Error ? `Value adjustments could not be read. ${err.message}` : "Value adjustments could not be read. The preview was not shown.", { cause: err });
  }
}

function replayValue(method: StockMethod, rows: MoveRow[], values: ValueRow[], itemId: string) {
  const events: CostEvent[] = [];
  rows.forEach((row, index) => {
    if (asStr(row.item_id) !== itemId) return;
    const qty = asNum(row.quantity);
    if (asStr(row.type) === "IN") {
      events.push({ kind: "in", id: asStr(row.id), date: asStr(row.move_date).slice(0, 10), seq: index, qty, unitCost: asNum(row.unit_cost) });
    } else if (asStr(row.type) === "OUT") {
      events.push({ kind: "out", id: asStr(row.id), date: asStr(row.move_date).slice(0, 10), seq: index, qty });
    }
  });
  values.forEach((row, index) => {
    if (asStr(row.item_id) !== itemId) return;
    events.push({ kind: "value", id: asStr(row.id), date: asStr(row.event_date).slice(0, 10), seq: 100000 + index, amount: asNum(row.amount) });
  });
  return replayStock(method, events);
}

export const getStockValuation = createServerFn({ method: "GET", name: "stock-valuation.getStockValuation" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "settings", "view");
    await ensureStockSchema(sql);
    const method = await stockValuationMethod(sql);
    const meta = await sql.query<{ stock_method_at: string | null; stock_method_by: string | null }>(
      "select stock_method_at::text as stock_method_at, stock_method_by from settings where id = 'company'",
    );
    const items = await sql.query<{ n: number; value: number }>(
      `select count(*)::int as n, coalesce(sum(stock_qty * cost_price), 0) as value
       from items where coalesce(is_service, false) = false and coalesce(item_kind, 'INVENTORY') = 'INVENTORY'`,
    );
    return {
      method,
      engine: STOCK_ENGINE,
      appliedAt: meta[0]?.stock_method_at ? asStr(meta[0].stock_method_at).slice(0, 19) : "",
      appliedBy: meta[0]?.stock_method_by ? asStr(meta[0].stock_method_by) : "",
      itemCount: asNum(items[0]?.n),
      carryingValue: money(items[0]?.value),
      legacy: method === "MOVING_AVERAGE" && !meta[0]?.stock_method_at,
    };
  });

export const previewStockValuation = createServerFn({ method: "POST", name: "stock-valuation.previewStockValuation" })
  .middleware([authMiddleware])
  .validator((d: { method?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    await requireModule(sql, context.userId, "settings", "view");
    if (!isStockMethod(data.method)) throw new Error("Choose FIFO or moving average.");
    await ensureStockSchema(sql);
    await ensureAdjustTables(sql);
    const current = await stockValuationMethod(sql);
    const items = await sql.query<{ id: string; code: string; name: string; stock_qty: number; cost_price: number }>(
      `select id, coalesce(code, '') as code, name, stock_qty, cost_price from items
       where coalesce(is_service, false) = false and coalesce(item_kind, 'INVENTORY') = 'INVENTORY'`,
    );
    const moves = await movements(sql);
    const values = await valueRows(sql);
    let currentValue = 0;
    let nextValue = 0;
    const rows: Array<{ code: string; name: string; qty: number; now: number; next: number; diff: number }> = [];
    for (const item of items) {
      const now = money(asNum(item.stock_qty) * asNum(item.cost_price));
      const replay = replayValue(data.method, moves, values, asStr(item.id));
      const diff = money(replay.value - now);
      currentValue = money(currentValue + now);
      nextValue = money(nextValue + replay.value);
      if (Math.abs(diff) > 0.009 || asNum(item.stock_qty) > 0.0001) {
        rows.push({ code: asStr(item.code), name: asStr(item.name), qty: asNum(item.stock_qty), now, next: replay.value, diff });
      }
    }
    rows.sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
    return {
      current,
      next: data.method,
      engine: STOCK_ENGINE,
      simulation: true,
      currentValue,
      nextValue,
      difference: money(nextValue - currentValue),
      movementCount: moves.length,
      note: moves.length || values.length
        ? "This preview replays stock movements and value adjustments. It does not post a journal or change invoices."
        : "There is no stock movement history to replay. Applying FIFO keeps the quantity and cost already stored on each item as one opening layer.",
      rows: rows.slice(0, 80),
    };
  });

export const applyStockValuation = createServerFn({ method: "POST", name: "stock-valuation.applyStockValuation" })
  .middleware([authMiddleware])
  .validator((d: { method?: string; confirm?: string }) => d)
  .handler(async ({ data, context }) => {
    const sql = await appSql();
    const staff = await requireModule(sql, context.userId, "settings", "edit");
    if (staff.role !== "ADMIN" && staff.role !== "SUPERADMIN") {
      throw new Error("An administrator must apply a stock valuation change.");
    }
    if (data.confirm !== "APPLY") throw new Error("Review the preview, then confirm the valuation change.");
    if (!isStockMethod(data.method)) throw new Error("Choose FIFO or moving average.");
    await ensureStockSchema(sql);
    const previous = await stockValuationMethod(sql);
    await sql.query(
      "update settings set stock_valuation_method = $1, stock_method_at = now(), stock_method_by = $2 where id = 'company'",
      [data.method, staff.name || staff.user_id],
    );
    let seeded = 0;
    if (data.method === "FIFO") {
      const items = await sql.query<{ id: string; stock_qty: number; cost_price: number }>(
        `select id, stock_qty, cost_price from items
         where coalesce(is_service, false) = false and stock_qty > 0.0001
           and not exists (select 1 from stock_layers l where l.item_id = items.id)`,
      );
      for (const item of items) {
        const qty = asNum(item.stock_qty);
        const unit = asNum(item.cost_price);
        await sql.query(
          `insert into stock_layers (id, item_id, source_ref, source_type, source_id, layer_date, seq, qty_in, qty_left, unit_cost, value_left)
           values ($1,$2,'aggregate-opening','Aggregate opening','','2000-01-01',0,$3,$3,$4,$5)`,
          [nid(), item.id, qty, unit, money(qty * unit)],
        );
        seeded += 1;
      }
    }
    await writeAudit(sql, staff, {
      action: "SET_STOCK_METHOD",
      entityType: "Settings",
      entityNo: data.method,
      notes: `from ${previous}; engine ${STOCK_ENGINE}; opening layers ${seeded}; journals not rewritten`,
    });
    return { ok: true, method: data.method, seeded, previous };
  });
