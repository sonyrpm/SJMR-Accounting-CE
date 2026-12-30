import { ensureStockFeatureTables } from "../../desktop/feature-schema.mjs";
import type { Sql } from "@/lib/db";
import { asNum, asStr } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { money, money4 } from "@/lib/money";
import { returnSlice, qtyOf } from "@/lib/item-units";
import { ensureItemUnitSchema } from "@/lib/item-catalog-seed";
import { sqlScope } from "@/lib/schema-ready";
import { consumeFifo, issuedUnitCost, type StockMethod } from "@/lib/stock-cost";

export type StockMoveOpts = {
  blockNegative?: boolean;
  sourceType?: string;
  sourceId?: string;
  layerDate?: string;
  /** Sale, or goods sent back to a vendor (Fix 932): a quantity above what is on hand is a shortage with a provisional cost (Fix 120). */
  trackShortage?: boolean;
  /** Called with the shortage a tracked issue created (quantity and the provisional unit cost it carried). */
  onShortage?: (shortage: { qty: number; unitCost: number }) => void;
  /** Receipt (purchase, stock adjustment in): cover the open shortages of the item at this receipt's cost. */
  settleShortage?: boolean;
  /** Credit note return: units that belong to a shortage of this invoice cancel it instead of adding stock. */
  cancelShortageOfInvoice?: string;
  /** Credit note return (Fix 932): the unit cost of the returned units that are real goods, when the others only cancel a shortage. */
  goodsUnitCost?: number;
};

const schemaReady = new WeakMap<object, Promise<void>>();

async function applyStockSchema(sql: Sql) {
  await ensureStockFeatureTables(sql);
  await sql.query("alter table settings add column if not exists stock_valuation_method text");
  await sql.query("alter table settings add column if not exists stock_method_at timestamptz");
  await sql.query("alter table settings add column if not exists stock_method_by text");
  await sql.query("alter table stock_movements add column if not exists unit_cost double precision");
  await sql.query("alter table stock_movements add column if not exists source_type text");
  await sql.query("alter table stock_movements add column if not exists source_id text");
  await sql.query("alter table stock_movements add column if not exists cost_amount double precision");
  // Fix 707: stock_movements had only its primary key. These match the stock reports' order (per item, and for all items) and the
  // per-item checks (item delete, movement counts). Only speed-ups: if one cannot be made the reads work exactly as before.
  for (const ddl of [
    "create index if not exists stock_movements_item_order_idx on stock_movements (item_id, move_date, created_at, id)",
    "create index if not exists stock_movements_order_idx on stock_movements (move_date, created_at, id)",
  ]) {
    await sql.query(ddl).catch(() => undefined);
  }
}

export async function ensureStockSchema(sql: Sql) {
  const key = sqlScope(sql as object);
  let pending = schemaReady.get(key);
  if (!pending) {
    pending = applyStockSchema(sql).catch((err) => {
      schemaReady.delete(key);
      throw err;
    });
    schemaReady.set(key, pending);
  }
  await pending;
}

export async function stockValuationMethod(sql: Sql): Promise<StockMethod> {
  await ensureStockSchema(sql);
  const rows = await sql.query<{ stock_valuation_method: string | null }>(
    "select stock_valuation_method from settings where id = 'company'",
  );
  const raw = rows[0]?.stock_valuation_method;
  if (raw == null || String(raw).trim() === "") return "MOVING_AVERAGE";
  if (raw === "FIFO" || raw === "MOVING_AVERAGE") return raw;
  throw new Error(`Stock valuation method “${String(raw)}” is not recognised. Nothing was posted.`);
}

/** Blank legacy rows may be reversed only when the printed number belongs to one document. */
export function legacyRefIsAmbiguous(
  sourceType: string,
  counts: { invoice: number; purchase: number; credit: number; debit: number },
) {
  const buckets: Array<[string, number]> = [
    ["Tax invoice", counts.invoice],
    ["Purchase", counts.purchase],
    ["Credit note", counts.credit],
    ["Debit note", counts.debit],
  ];
  if (!sourceType) {
    const used = buckets.filter(([, n]) => n > 0);
    return used.length > 1 || buckets.some(([, n]) => n > 1);
  }
  const others = buckets.filter(([type]) => type !== sourceType).reduce((sum, [, n]) => sum + n, 0);
  const own = buckets.find(([type]) => type === sourceType)?.[1] ?? 0;
  return others > 0 || own > 1;
}

async function insertMove(
  sql: Sql,
  itemId: string,
  type: "IN" | "OUT",
  qty: number,
  unitCost: number,
  ref: string,
  remarks: string,
  date: string,
  opts?: StockMoveOpts,
  moveId = nid(),
) {
  const cost = money(qty * unitCost);
  await sql.query(
    `insert into stock_movements (id, item_id, type, quantity, reference, remarks, move_date, unit_cost, source_type, source_id, cost_amount)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [moveId, itemId, type, qty, ref, remarks, date, money4(unitCost), opts?.sourceType || remarks || null, opts?.sourceId || null, cost],
  );
  return moveId;
}

export async function refreshCarryingCost(sql: Sql, itemId: string) {
  const rows = await sql.query<{ qty: number; value: number }>(
    `select coalesce(sum(qty_left),0) as qty, coalesce(sum(value_left),0) as value
     from stock_layers where item_id = $1 and qty_left > 0.0000001`,
    [itemId],
  );
  const qty = asNum(rows[0]?.qty);
  const value = money(rows[0]?.value);
  const average = qty > 0.0000001 ? money4(value / qty) : 0;
  await sql.query("update items set cost_price = $1 where id = $2", [average, itemId]);
}

async function loadLayers(sql: Sql, itemId: string) {
  const rows = await sql.query<{ id: string; qty_left: number; unit_cost: number; value_left: number; layer_date: string; seq: number }>(
    `select id, qty_left, unit_cost, value_left, coalesce(layer_date, '') as layer_date, coalesce(seq, 0) as seq
     from stock_layers where item_id = $1 and qty_left > 0.0000001
     order by layer_date, seq, id`,
    [itemId],
  );
  return rows.map((row) => ({
    id: asStr(row.id),
    qty: asNum(row.qty_left),
    unitCost: asNum(row.unit_cost),
    value: money(row.value_left),
    date: asStr(row.layer_date),
    seq: asNum(row.seq),
  }));
}

async function seedAggregateLayer(sql: Sql, itemId: string, qty: number, unitCost: number) {
  const existing = await sql.query<{ n: number }>("select count(*)::int as n from stock_layers where item_id = $1", [itemId]);
  if (asNum(existing[0]?.n) > 0 || qty <= 0.0000001) return;
  const value = money(qty * unitCost);
  await sql.query(
    `insert into stock_layers (id, item_id, source_ref, source_type, source_id, layer_date, seq, qty_in, qty_left, unit_cost, value_left)
     values ($1,$2,'aggregate-opening','Aggregate opening','',$3,0,$4,$4,$5,$6)`,
    [nid(), itemId, "2000-01-01", qty, money4(unitCost), value],
  );
}

const SHORT_EPS = 0.0000001;

async function noteShortage(sql: Sql, itemId: string, moveId: string, qty: number, unitCost: number, ref: string, date: string, opts?: StockMoveOpts) {
  const { recordShortage } = await import("@/lib/stock-shortage");
  await recordShortage(sql, { itemId, moveId, qty, unitCost, ref, date, sourceType: opts?.sourceType || "", sourceId: opts?.sourceId || "" });
  opts?.onShortage?.({ qty, unitCost });
}

export async function applyStockOut(
  sql: Sql,
  itemId: string,
  qty: number,
  ref: string,
  date: string,
  remarks: string,
  opts?: StockMoveOpts,
) {
  if (!itemId || qty <= 0) return 0;
  await ensureStockSchema(sql);
  const method = await stockValuationMethod(sql);
  const block = Boolean(opts?.blockNegative);
  if (method !== "FIFO") {
    let rows: Array<{ cost_price: number; stock_qty: number }>;
    if (block) {
      rows = await sql.query<{ cost_price: number; stock_qty: number }>(
        `update items set stock_qty = stock_qty - $1
         where id = $2 and coalesce(is_service, false) = false and stock_qty >= $1
         returning cost_price, stock_qty`,
        [qty, itemId],
      );
      if (!rows[0]) {
        const check = await sql.query<{ name: string; is_service: boolean }>(
          "select name, is_service from items where id = $1",
          [itemId],
        );
        if (!check[0] || check[0].is_service) return 0;
        throw new Error(`Not enough stock for ${check[0].name}. Not saved.`);
      }
    } else {
      rows = await sql.query<{ cost_price: number; stock_qty: number }>(
        `update items set stock_qty = stock_qty - $1
         where id = $2 and coalesce(is_service, false) = false
         returning cost_price, stock_qty`,
        [qty, itemId],
      );
      if (!rows[0]) return 0;
    }
    const unit = asNum(rows[0].cost_price);
    const moveId = await insertMove(sql, itemId, "OUT", qty, unit, ref, remarks, date, opts);
    // On hand before this issue = what is left + what was just taken. The part above it is the shortage.
    const short = money4(Math.max(0, qty - Math.max(asNum(rows[0].stock_qty) + qty, 0)));
    if (opts?.trackShortage && short > SHORT_EPS) await noteShortage(sql, itemId, moveId, short, unit, ref, date, opts);
    return money(unit * qty);
  }

  const item = await sql.query<{ name: string; is_service: boolean; stock_qty: number; cost_price: number }>(
    "select name, is_service, stock_qty, cost_price from items where id = $1",
    [itemId],
  );
  if (!item[0] || item[0].is_service) return 0;
  const onHand = asNum(item[0].stock_qty);
  if (block && onHand + 0.0000001 < qty) throw new Error(`Not enough stock for ${item[0].name}. Not saved.`);
  await seedAggregateLayer(sql, itemId, onHand, asNum(item[0].cost_price));
  const used = consumeFifo(await loadLayers(sql, itemId), qty);
  if (block && used.short > 0.0000001) throw new Error(`Not enough stock for ${item[0].name}. Not saved.`);
  for (const layer of used.layers) {
    await sql.query("update stock_layers set qty_left = $1, value_left = $2 where id = $3", [layer.qty, layer.value, layer.id]);
  }
  const knownIds = new Set(used.layers.map((layer) => layer.id));
  const before = await loadLayers(sql, itemId);
  for (const layer of before) {
    if (!knownIds.has(layer.id)) await sql.query("update stock_layers set qty_left = 0, value_left = 0 where id = $1", [layer.id]);
  }
  await sql.query(
    "update items set stock_qty = stock_qty - $1 where id = $2 and coalesce(is_service, false) = false",
    [qty, itemId],
  );
  const unit = qty > 0.0000001 ? money4(used.cost / qty) : 0;
  const note = used.provisional ? `${remarks} · provisional cost` : remarks;
  const moveId = await insertMove(sql, itemId, "OUT", qty, unit, ref, note, date, opts);
  if (opts?.trackShortage && used.short > SHORT_EPS) {
    const ghost = used.taken.filter((part) => !part.id);
    const ghostQty = ghost.reduce((sum, part) => sum + part.qty, 0);
    const ghostValue = ghost.reduce((sum, part) => sum + part.value, 0);
    await noteShortage(sql, itemId, moveId, used.short, ghostQty > SHORT_EPS ? ghostValue / ghostQty : 0, ref, date, opts);
  }
  for (const part of used.taken) {
    if (!part.id || part.qty <= 0) continue;
    await sql.query(
      `insert into stock_alloc (id, item_id, issue_ref, issue_move_id, layer_id, qty, unit_cost, value, source_type, source_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [nid(), itemId, ref, moveId, part.id, part.qty, part.unitCost, part.value, opts?.sourceType || null, opts?.sourceId || null],
    );
  }
  await refreshCarryingCost(sql, itemId);
  return used.cost;
}

export async function applyStockIn(
  sql: Sql,
  itemId: string,
  qty: number,
  unitCost: number,
  ref: string,
  date: string,
  remarks: string,
  weighted = true,
  opts?: StockMoveOpts,
) {
  if (!itemId || qty <= 0) return;
  await ensureStockSchema(sql);
  const method = await stockValuationMethod(sql);
  if (method !== "FIFO" && opts?.cancelShortageOfInvoice) {
    // Fix 932: a customer return while something is short: cancel the shortage of that sale, then the goods that really came back cover the rest.
    const [was] = await averageLedger(sql, [itemId]);
    if (was && was.open > SHORT_EPS) {
      await insertMove(sql, itemId, "IN", qty, unitCost, ref, remarks, date, opts);
      await cancelReturnedShortage(sql, itemId, qty, ref, date, opts);
      await settleAverage(sql, itemId, money4(was.qty + qty), money(was.ledger + money(qty * unitCost)), date);
      return;
    }
  }
  if (method !== "FIFO") {
    const updated = await sql.query<{ id: string }>(
      // When the item was short (negative on hand), the units that remain after this receipt covered the shortage all come from this
      // receipt: their cost is this receipt's cost. (Fix 120: the old average counted the negative quantity as stock and inflated the cost.)
      `update items set
         cost_price = case
           when $4 = 1 and (stock_qty + $1) > 0.0001 then
             case when stock_qty < 0 then $2 else (stock_qty * cost_price + $1 * $2) / (stock_qty + $1) end
           else cost_price
         end,
         stock_qty = stock_qty + $1
       where id = $3 and coalesce(is_service, false) = false
       returning id`,
      [qty, unitCost, itemId, weighted ? 1 : 0],
    );
    if (!updated[0]) return;
    await insertMove(sql, itemId, "IN", qty, unitCost, ref, remarks, date, opts);
    if (opts?.cancelShortageOfInvoice) await cancelReturnedShortage(sql, itemId, qty, ref, date, opts);
    if (opts?.settleShortage) await settleReceipt(sql, itemId, qty, unitCost, ref, date, "", opts);
    return;
  }
  const updated = await sql.query<{ id: string }>(
    `update items set stock_qty = stock_qty + $1
     where id = $2 and coalesce(is_service, false) = false
     returning id`,
    [qty, itemId],
  );
  if (!updated[0]) return;
  const moveId = await insertMove(sql, itemId, "IN", qty, unitCost, ref, remarks, date, opts);
  // Units that cancel a shortage (a credit note for a sale that went out before the stock existed) are not stock: no cost layer for them.
  const cancelled = opts?.cancelShortageOfInvoice ? await cancelReturnedShortage(sql, itemId, qty, ref, date, opts) : 0;
  const layerQty = money4(qty - cancelled);
  const layerUnit = opts?.goodsUnitCost ?? unitCost;
  let layerId = "";
  if (layerQty > SHORT_EPS) {
    layerId = nid();
    const value = money(layerQty * layerUnit);
    await sql.query(
      // seq only breaks ties between layers of the same day, so it must always grow: one more than the item's highest.
      // (Fix 99: the clock modulo 1,000,000 wrapped every 16 min 40 s and a newer layer could sort before an older one.)
      `insert into stock_layers (id, item_id, source_ref, source_type, source_id, layer_date, seq, qty_in, qty_left, unit_cost, value_left)
       values ($1,$2,$3,$4,$5,$6,(select coalesce(max(seq), 0) + 1 from stock_layers where item_id = $2),$7,$7,$8,$9)`,
      [layerId, itemId, ref, opts?.sourceType || remarks || null, opts?.sourceId || null, opts?.layerDate || date, layerQty, money4(layerUnit), value],
    );
  }
  void moveId;
  // Fix 932: goods a customer brings back cover another sale that is still short, like any receipt.
  if ((opts?.settleShortage || opts?.cancelShortageOfInvoice) && layerId) await settleReceipt(sql, itemId, layerQty, layerUnit, ref, date, layerId, opts);
  await refreshCarryingCost(sql, itemId);
}

async function cancelReturnedShortage(sql: Sql, itemId: string, qty: number, ref: string, date: string, opts?: StockMoveOpts) {
  const { cancelShortageByReturn } = await import("@/lib/stock-shortage");
  return cancelShortageByReturn(sql, { invoiceId: opts?.cancelShortageOfInvoice || "", itemId, qty, noteId: opts?.sourceId || "", noteRef: ref, date });
}

async function settleReceipt(sql: Sql, itemId: string, qty: number, unitCost: number, ref: string, date: string, layerId: string, opts?: StockMoveOpts) {
  const { settleShortagesForReceipt } = await import("@/lib/stock-shortage");
  return settleShortagesForReceipt(sql, { itemId, qty, unitCost, ref, date, sourceType: opts?.sourceType || "", sourceId: opts?.sourceId || "", layerId });
}

type ScopedMove = {
  id: string;
  item_id: string;
  type: string;
  quantity: number;
  unit_cost: number;
  cost_amount: number | null;
  move_date: string;
  reference: string;
  source_type: string;
  source_id: string;
};

async function printedCounts(sql: Sql, ref: string) {
  const one = async (table: string, column: string) => {
    const rows = await sql.query<{ n: number }>(
      `select count(*)::int as n from ${table} where ${column} = $1`,
      [ref],
    );
    return asNum(rows[0]?.n);
  };
  return {
    invoice: await one("invoices", "invoice_no"),
    purchase: await one("purchases", "purchase_no"),
    credit: await one("credit_notes", "credit_note_no"),
    debit: await one("debit_notes", "debit_note_no"),
  };
}

const AMBIGUOUS_STOCK = "Stock for this number matches more than one document and has no document id. Nothing was changed. Reconcile this stock manually before reversing.";

async function scopedMoves(sql: Sql, ref: string, sourceType: string, sourceId: string): Promise<ScopedMove[]> {
  const rows = await sql.query<ScopedMove>(
    `select id, item_id, type, quantity, coalesce(unit_cost, 0) as unit_cost, cost_amount, coalesce(move_date::text, '') as move_date, reference,
            coalesce(source_type, '') as source_type, coalesce(source_id, '') as source_id
     from stock_movements
     where reference = $1 or ($2 <> '' and source_id = $2)`,
    [ref, sourceId],
  );
  const mine: ScopedMove[] = [];
  const blank: ScopedMove[] = [];
  for (const row of rows) {
    const sid = asStr(row.source_id);
    const st = asStr(row.source_type);
    if (sourceId && sid === sourceId && (!st || !sourceType || st === sourceType)) {
      mine.push(row);
      continue;
    }
    if (sid) continue;
    if (asStr(row.reference) !== ref) continue;
    if (st && sourceType && st !== sourceType) continue;
    if (st && sourceType && st === sourceType) {
      mine.push(row);
      continue;
    }
    if (!st) blank.push(row);
  }
  if (blank.length) {
    const counts = await printedCounts(sql, ref);
    if (legacyRefIsAmbiguous(sourceType, counts)) throw new Error(AMBIGUOUS_STOCK);
    mine.push(...blank);
  }
  const seen = new Set<string>();
  return mine.filter((row) => {
    const id = asStr(row.id);
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

async function undoMoves(sql: Sql, moves: ScopedMove[]) {
  const items = new Set<string>();
  for (const m of moves) {
    const qty = asNum(m.quantity);
    const id = asStr(m.item_id);
    const moveCost = asNum(m.unit_cost);
    if (qty <= 0 || !id) continue;
    items.add(id);
    const row = await sql.query<{ stock_qty: number; cost_price: number }>(
      "select stock_qty, cost_price from items where id = $1",
      [id],
    );
    if (!row[0]) continue;
    const curQty = asNum(row[0].stock_qty);
    const curCost = asNum(row[0].cost_price);
    if (asStr(m.type) === "OUT") {
      const newQty = curQty + qty;
      const newCost = newQty > 0.0001 ? money4((curQty * curCost + qty * moveCost) / newQty) : moveCost;
      await sql.query("update items set stock_qty = $1, cost_price = $2 where id = $3", [newQty, newCost, id]);
    } else {
      const newQty = money4(curQty - qty);
      if (newQty > 0.0001) {
        const prevVal = curQty * curCost - qty * moveCost;
        if (prevVal < -0.05) throw new Error("This receipt cannot be reversed because the stock value would go negative.");
        const newCost = money4(Math.max(0, prevVal / newQty));
        await sql.query("update items set stock_qty = $1, cost_price = $2 where id = $3", [newQty, newCost, id]);
      } else if (newQty < -0.0001) {
        throw new Error("This receipt cannot be reversed because the quantity was already issued.");
      } else {
        await sql.query("update items set stock_qty = 0 where id = $1", [id]);
      }
    }
  }
  if (moves.length) {
    const ids = moves.map((row) => asStr(row.id)).filter(Boolean);
    const ph = ids.map((_, i) => `$${i + 1}`).join(",");
    await sql.query(`delete from stock_movements where id in (${ph})`, ids);
  }
  return items;
}

type AverageState = { itemId: string; qty: number; ledger: number; open: number };

/**
 * Moving average: the quantity on hand (net of what is short) and what the Inventory account holds for the item. While the item is short
 * and no goods are there, the account holds minus the provisional cost of the open shortages, whatever the item's last cost says.
 */
async function averageLedger(sql: Sql, itemIds: string[]): Promise<AverageState[]> {
  if (!itemIds.length) return [];
  const rows = await sql.query<{ id: string; stock_qty: number; cost_price: number }>(
    "select id, stock_qty, cost_price from items where id = any($1::text[]) and coalesce(is_service, false) = false",
    [itemIds],
  );
  const short = await sql.query<{ item_id: string; qty_open: number; unit_cost: number }>(
    "select item_id, qty_open, unit_cost from stock_shortages where item_id = any($1::text[]) and qty_open > 0.0000001",
    [itemIds],
  );
  return rows.map((row) => {
    const qty = asNum(row.stock_qty);
    const mine = short.filter((s) => asStr(s.item_id) === asStr(row.id));
    const open = mine.reduce((sum, s) => sum + asNum(s.qty_open), 0);
    const provisional = mine.reduce((sum, s) => sum + money(asNum(s.qty_open) * asNum(s.unit_cost)), 0);
    return { itemId: asStr(row.id), qty, open, ledger: money(qty + open > 0.0001 ? qty * asNum(row.cost_price) : -provisional) };
  });
}

/** Moving average: the new quantity and value of an item; goods that are there cover what is short, and the average cost follows. */
async function settleAverage(sql: Sql, itemId: string, qty: number, ledger: number, date: string, takingBack = false) {
  const { coverFromAverage } = await import("@/lib/stock-shortage");
  const cost = await coverFromAverage(sql, itemId, qty, ledger, date, takingBack);
  await sql.query("update items set stock_qty = $1, cost_price = coalesce($2::double precision, cost_price) where id = $3", [qty, cost, itemId]);
}

const moveValue = (move: ScopedMove) => (move.cost_amount == null ? money(asNum(move.quantity) * asNum(move.unit_cost)) : money(move.cost_amount));
const byItem = (moves: ScopedMove[]) => {
  const map = new Map<string, ScopedMove[]>();
  for (const move of moves) if (asStr(move.item_id)) map.set(asStr(move.item_id), [...(map.get(asStr(move.item_id)) || []), move]);
  return map;
};

async function dropMoves(sql: Sql, moves: ScopedMove[]) {
  const ids = moves.map((move) => asStr(move.id));
  if (ids.length) await sql.query(`delete from stock_movements where id in (${ids.map((_, i) => `$${i + 1}`).join(",")})`, ids);
}

/** Moving average (Fix 932): the stock lines of a document are taken back for an item that was short before, or is short without them. */
async function undoWhileShort(sql: Sql, was: AverageState, moves: ScopedMove[]) {
  const sign = (move: ScopedMove) => (asStr(move.type) === "OUT" ? 1 : -1);
  const change = moves.reduce((sum, move) => sum + sign(move) * asNum(move.quantity), 0);
  const ledger = moves.reduce((sum, move) => sum + sign(move) * moveValue(move), was.ledger);
  const own = moves.map((move) => asStr(move.move_date).slice(0, 10)).sort().pop() || "";
  // The average holds every receipt so far, so a correction is dated with the latest one (never before the document itself).
  const last = await sql.query<{ d: string | null }>(
    `select max(move_date)::text as d from stock_movements where item_id = $1 and type = 'IN' and not (id = any($2::text[]))`,
    [was.itemId, moves.map((move) => asStr(move.id))],
  );
  const received = asStr(last[0]?.d).slice(0, 10);
  await settleAverage(sql, was.itemId, money4(was.qty + change), money(ledger), received > own ? received : own, change < 0);
  await dropMoves(sql, moves);
}

/** `quiet`: only the stock lines go back (a repair of imported stock): no shortage is covered and nothing is posted. */
export async function reverseStockRef(sql: Sql, ref: string, sourceType?: string, sourceId?: string, quiet = false) {
  await ensureStockSchema(sql);
  const type = sourceType || "";
  const id = sourceId || "";
  const method = await stockValuationMethod(sql);
  const moves = await scopedMoves(sql, ref, type, id);
  const items = byItem(moves);
  const shortage = await import("@/lib/stock-shortage");
  const before = method !== "FIFO" && !quiet ? await averageLedger(sql, [...items.keys()]) : [];
  // Fix 932: the items this document was short of (a sale, goods sent back), or whose shortage it had cancelled (a customer return).
  let short: string[] = [];
  if (id) {
    // Fix 120: a receipt that covered a sale cannot go while that sale stands; a sale takes its corrections back with it.
    await shortage.assertReceiptNotSettled(sql, id);
    if (type === "Tax invoice" || type === "Debit note") short = (await shortage.undoShortagesOfSale(sql, id)) || [];
    else if (type === "Credit note") short = (await shortage.undoReturnsOfNote(sql, id)) || [];
  }
  if (method !== "FIFO") {
    const open = new Set((quiet ? [] : await averageLedger(sql, [...items.keys()])).filter((row) => row.open > SHORT_EPS).map((row) => row.itemId));
    const special = before.filter((row) => row.open > SHORT_EPS || open.has(row.itemId));
    for (const was of special) await undoWhileShort(sql, was, items.get(was.itemId) || []);
    const done = new Set(special.map((row) => row.itemId));
    await undoMoves(sql, moves.filter((move) => !done.has(asStr(move.item_id))));
    return;
  }
  // Fix 932: goods that are on hand after the undo cover what is short (this sale again, or another one).
  const cover = async () => {
    if (quiet) return;
    for (const [itemId, list] of items) {
      const covered = await shortage.coverFromLayers(sql, itemId, list.map((move) => asStr(move.move_date).slice(0, 10)).sort().pop() || "");
      if (covered > SHORT_EPS) await refreshCarryingCost(sql, itemId);
    }
  };
  const moveIds = new Set(moves.map((row) => asStr(row.id)));
  const allocRows = await sql.query<{
    id: string; layer_id: string; qty: number; value: number; item_id: string;
    issue_ref: string; issue_move_id: string; source_id: string; source_type: string;
  }>(
    `select id, layer_id, qty, value, item_id, coalesce(issue_ref, '') as issue_ref,
            coalesce(issue_move_id, '') as issue_move_id, coalesce(source_id, '') as source_id,
            coalesce(source_type, '') as source_type
     from stock_alloc
     where issue_ref = $1 or ($2 <> '' and source_id = $2) or issue_move_id in (select id from stock_movements where reference = $1 or ($2 <> '' and source_id = $2))`,
    [ref, id],
  );
  let ambiguous: boolean | null = null;
  const allocs = allocRows.filter((row) => {
    const sid = asStr(row.source_id);
    const st = asStr(row.source_type);
    if (id && sid === id && (!st || !type || st === type)) return true;
    if (sid && sid !== id) return false;
    if (asStr(row.issue_move_id) && moveIds.has(asStr(row.issue_move_id))) return true;
    if (asStr(row.issue_move_id) && !moveIds.has(asStr(row.issue_move_id))) return false;
    if (st && type && st !== type) return false;
    if (asStr(row.issue_ref) !== ref) return false;
    return true;
  });
  const needsLegacy = allocs.some((row) => !asStr(row.source_id) && !asStr(row.issue_move_id) && !asStr(row.source_type));
  if (needsLegacy) {
    ambiguous = legacyRefIsAmbiguous(type, await printedCounts(sql, ref));
    if (ambiguous) throw new Error(AMBIGUOUS_STOCK);
  }
  const layerRows = await sql.query<{ id: string; item_id: string; qty_in: number; qty_left: number; source_ref: string; source_id: string; source_type: string }>(
    `select id, item_id, qty_in, qty_left, coalesce(source_ref, '') as source_ref,
            coalesce(source_id, '') as source_id, coalesce(source_type, '') as source_type
     from stock_layers
     where source_ref = $1 or ($2 <> '' and source_id = $2)`,
    [ref, id],
  );
  const layers = layerRows.filter((row) => {
    const sid = asStr(row.source_id);
    const st = asStr(row.source_type);
    if (id && sid === id && (!st || !type || st === type)) return true;
    if (sid) return false;
    if (st && type && st !== type) return false;
    if (asStr(row.source_ref) !== ref) return false;
    if (!st && ambiguous === null) return true;
    return !st ? ambiguous === false : true;
  });
  const untypedLayers = layers.filter((row) => !asStr(row.source_id) && !asStr(row.source_type));
  if (untypedLayers.length && ambiguous == null) {
    ambiguous = legacyRefIsAmbiguous(type, await printedCounts(sql, ref));
    if (ambiguous) throw new Error(AMBIGUOUS_STOCK);
  }
  if (ambiguous) {
    throw new Error(AMBIGUOUS_STOCK);
  }
  if (!allocs.length && !layers.length) {
    // Fix 932: a document that only sold goods that were not there, or took such goods back, is in no cost layer. Its quantity alone changes;
    // the cost of the item is that of its layers.
    const plain = moves.filter((move) => short.includes(asStr(move.item_id)));
    for (const move of plain) {
      await sql.query("update items set stock_qty = stock_qty + $1 where id = $2", [(asStr(move.type) === "OUT" ? 1 : -1) * asNum(move.quantity), move.item_id]);
    }
    await dropMoves(sql, plain);
    await undoMoves(sql, moves.filter((move) => !short.includes(asStr(move.item_id))));
    await cover();
    return;
  }
  for (const layer of layers) {
    if (asNum(layer.qty_left) + 0.0001 < asNum(layer.qty_in)) {
      throw new Error("This receipt was already issued. Reverse the later issue first. Nothing was changed.");
    }
  }
  const touched = new Set<string>();
  for (const alloc of allocs) {
    touched.add(asStr(alloc.item_id));
    await sql.query(
      "update stock_layers set qty_left = qty_left + $1, value_left = value_left + $2 where id = $3",
      [asNum(alloc.qty), money(alloc.value), alloc.layer_id],
    );
  }
  if (allocs.length) {
    const ids = allocs.map((row) => asStr(row.id));
    const ph = ids.map((_, i) => `$${i + 1}`).join(",");
    await sql.query(`delete from stock_alloc where id in (${ph})`, ids);
  }
  for (const layer of layers) touched.add(asStr(layer.item_id));
  if (layers.length) {
    const ids = layers.map((row) => asStr(row.id));
    const ph = ids.map((_, i) => `$${i + 1}`).join(",");
    await sql.query(`delete from stock_layers where id in (${ph})`, ids);
  }
  for (const move of moves) {
    const sign = move.type === "OUT" ? 1 : -1;
    touched.add(asStr(move.item_id));
    await sql.query("update items set stock_qty = stock_qty + $1 where id = $2", [sign * asNum(move.quantity), move.item_id]);
  }
  if (moves.length) {
    const ids = moves.map((row) => asStr(row.id));
    const ph = ids.map((_, i) => `$${i + 1}`).join(",");
    await sql.query(`delete from stock_movements where id in (${ph})`, ids);
  }
  for (const itemId of touched) await refreshCarryingCost(sql, itemId);
  await cover();
}

export async function returnFromInvoice(
  sql: Sql,
  invoiceId: string,
  netAmount: number,
  ref: string,
  date: string,
  explicit?: Array<{ itemId: string; quantity: number; invoiceItemId?: string }>,
  noteId?: string,
): Promise<number> {
  await ensureItemUnitSchema(sql);
  const items = await sql.query<Record<string, unknown>>(
    `select to_jsonb(ii)->>'id' as invoice_item_id, ii.item_id, ii.quantity, ii.unit_price, ii.unit_factor, ii.base_qty, it.cost_price, it.is_service
     from invoice_items ii left join items it on it.id = ii.item_id
     where ii.invoice_id = $1 order by ii.sort_order desc`,
    [invoiceId],
  );
  const priorRows = await sql.query<{ item_id: string; qty: number }>(
    `select sm.item_id, coalesce(sum(sm.quantity), 0) as qty
     from stock_movements sm
     where sm.type = 'IN'
       and sm.reference <> $2
       and (
         sm.source_id in (select id from credit_notes where invoice_id = $1)
         or (
           coalesce(sm.source_id, '') = ''
           and sm.reference in (select credit_note_no from credit_notes where invoice_id = $1)
           and coalesce(sm.source_type, '') in ('', 'Credit note')
         )
       )
     group by sm.item_id`,
    [invoiceId, ref],
  );
  const prior: Record<string, number> = {};
  for (const r of priorRows) prior[asStr(r.item_id)] = asNum(r.qty);

  const byLine = Boolean(explicit?.length && explicit.every((line) => line.invoiceItemId));
  const priorLines: Record<string, number> = {};
  if (byLine) {
    const rows = await sql.query<{ invoice_item_id: string; quantity: number }>(
      `select cni.invoice_item_id, sum(cni.quantity) as quantity from credit_note_items cni
       join credit_notes cn on cn.id = cni.credit_note_id
       where cn.invoice_id = $1 and cn.credit_note_no <> $2 and cni.invoice_item_id is not null
       group by cni.invoice_item_id`, [invoiceId, ref],
    );
    for (const row of rows) priorLines[row.invoice_item_id] = asNum(row.quantity);
    for (const line of items) {
      const factor = asNum(line.unit_factor) > 0 ? asNum(line.unit_factor) : 1;
      const known = (priorLines[asStr(line.invoice_item_id)] || 0) * factor;
      prior[asStr(line.item_id)] = qtyOf(Math.max(0, (prior[asStr(line.item_id)] || 0) - known));
    }
  }

  const wanted: Record<string, number> = {};
  if (explicit && explicit.length) {
    for (const line of explicit) {
      const id = String(line.itemId || "").trim();
      const q = asNum(line.quantity);
      if (!id || q <= 0) continue;
      const key = byLine ? String(line.invoiceItemId) : id;
      wanted[key] = (wanted[key] || 0) + q;
    }
  }

  const invoice = await sql.query<{ invoice_no: string }>("select invoice_no from invoices where id = $1", [invoiceId]);
  const invoiceNo = invoice[0] ? asStr(invoice[0].invoice_no) : "";
  let remain = money(netAmount);
  let cogs = 0;
  const { inClosedYear, returnedCost } = await import("@/lib/stock-shortage");
  for (const it of items) {
    if (!it.item_id || it.is_service) continue;
    const itemId = asStr(it.item_id);
    const key = byLine ? asStr(it.invoice_item_id) : itemId;
    const unitPrice = asNum(it.unit_price);
    const factor = asNum(it.unit_factor) > 0 ? asNum(it.unit_factor) : 1;
    const lineBase = asNum(it.base_qty) > 0 ? asNum(it.base_qty) : qtyOf(asNum(it.quantity) * factor);
    const legacyPrior = prior[itemId] || 0;
    const priorBase = legacyPrior + (byLine ? (priorLines[key] || 0) * factor : 0);
    // Allocate earlier notes across the original lines once, not against every repeated item line.
    prior[itemId] = qtyOf(Math.max(0, legacyPrior - Math.max(0, lineBase - (byLine ? (priorLines[key] || 0) * factor : 0))));
    const slice = returnSlice({
      enteredQty: asNum(it.quantity),
      factor: it.unit_factor == null || it.unit_factor === "" ? null : asNum(it.unit_factor),
      baseQty: it.base_qty == null || it.base_qty === "" ? null : asNum(it.base_qty),
      priorBase,
      unitPrice,
      wantedEntered: Object.keys(wanted).length ? (wanted[key] || 0) : null,
      moneyRemain: remain,
    });
    if (slice.base < 0.0001) continue;
    let original = asNum(it.cost_price);
    let layerDate = date;
    let issued: { issuedQty: number; issuedCost: number } | null = null;
    if (invoiceNo) {
      const outs = await sql.query<{ quantity: number; unit_cost: number; cost_amount: number | null; move_date: string }>(
        `select quantity, coalesce(unit_cost, 0) as unit_cost, cost_amount, move_date::text as move_date
         from stock_movements
         where item_id = $2 and type = 'OUT'
           and (
             ($3 <> '' and source_id = $3 and coalesce(source_type, '') in ('', 'Tax invoice'))
             or (coalesce(source_id, '') = '' and reference = $1 and coalesce(source_type, '') in ('', 'Tax invoice'))
           )`,
        [invoiceNo, itemId, invoiceId],
      );
      if (outs.length) {
        original = issuedUnitCost(outs.map((row) => ({ qty: asNum(row.quantity), unitCost: asNum(row.unit_cost) })), original);
        layerDate = asStr(outs[0].move_date).slice(0, 10) || date;
        // Fix 932: goods sold in a year that is closed by now come back as stock of the note's own date.
        if (layerDate !== date && (await inClosedYear(sql, layerDate))) layerDate = date;
        issued = {
          issuedQty: outs.reduce((sum, row) => sum + asNum(row.quantity), 0),
          issuedCost: outs.reduce((sum, row) => sum + (row.cost_amount == null ? asNum(row.quantity) * asNum(row.unit_cost) : asNum(row.cost_amount)), 0),
        };
      }
    }
    // Fix 932: units that were never covered by stock go back at the provisional cost of the sale, the others at the cost they really had.
    const part = issued ? await returnedCost(sql, { invoiceId, itemId, qty: slice.base, ...issued }) : null;
    const cost = part ? part.cost : money(original * slice.base);
    await applyStockIn(sql, itemId, slice.base, part ? part.cost / slice.base : original, ref, date, "Credit note return", true, {
      sourceType: "Credit note",
      sourceId: noteId || "",
      layerDate,
      cancelShortageOfInvoice: invoiceId,
      ...(part ? { goodsUnitCost: part.goodsUnit } : {}),
    });
    cogs += cost;
    if (wanted[key]) wanted[key] = Math.max(0, wanted[key] - slice.entered);
    if (!Object.keys(wanted).length) remain = money(remain - slice.entered * unitPrice);
  }
  if (byLine && Object.entries(wanted).some(([key, qty]) => qty > 0.0000001 && !items.find((it) => asStr(it.invoice_item_id) === key)?.is_service)) {
    throw new Error("The returned stock quantity exceeds the quantity remaining on the invoice.");
  }
  return money(cogs);
}

export async function returnToVendor(
  sql: Sql,
  purchaseId: string,
  netAmount: number,
  ref: string,
  date: string,
  noteId?: string,
  /** Fix 350: the items and quantities the note returns. Absent or empty = the older value-based return from the last line. */
  explicit?: Array<{ itemId: string; quantity: number }>,
): Promise<number> {
  await ensureItemUnitSchema(sql);
  const items = await sql.query<Record<string, unknown>>(
    `select pi.item_id, pi.quantity, pi.unit_price, pi.unit_factor, pi.base_qty, it.cost_price, it.is_service
     from purchase_items pi left join items it on it.id = pi.item_id
     where pi.purchase_id = $1 order by pi.sort_order desc`,
    [purchaseId],
  );
  const priorRows = await sql.query<{ item_id: string; qty: number }>(
    `select sm.item_id, coalesce(sum(sm.quantity), 0) as qty
     from stock_movements sm
     where sm.type = 'OUT'
       and sm.reference <> $2
       and (
         sm.source_id in (select id from debit_notes where purchase_id = $1)
         or (
           coalesce(sm.source_id, '') = ''
           and sm.reference in (select debit_note_no from debit_notes where purchase_id = $1)
           and coalesce(sm.source_type, '') in ('', 'Debit note')
         )
       )
     group by sm.item_id`,
    [purchaseId, ref],
  );
  const prior: Record<string, number> = {};
  for (const r of priorRows) prior[asStr(r.item_id)] = asNum(r.qty);

  const wanted: Record<string, number> = {};
  for (const line of explicit || []) {
    const id = String(line.itemId || "").trim();
    const q = asNum(line.quantity);
    if (id && q > 0) wanted[id] = (wanted[id] || 0) + q;
  }
  const byItems = Object.keys(wanted).length > 0;
  let remain = money(netAmount);
  let value = 0;
  for (const it of items) {
    if (!byItems && remain <= 0) break;
    if (!it.item_id || it.is_service) continue;
    const itemId = asStr(it.item_id);
    const unitPrice = asNum(it.unit_price);
    const factor = asNum(it.unit_factor) > 0 ? asNum(it.unit_factor) : 1;
    const lineBase = asNum(it.base_qty) > 0 ? asNum(it.base_qty) : qtyOf(asNum(it.quantity) * factor);
    const priorBase = prior[itemId] || 0;
    prior[itemId] = qtyOf(Math.max(0, priorBase - lineBase));
    const slice = returnSlice({
      enteredQty: asNum(it.quantity),
      factor: it.unit_factor == null || it.unit_factor === "" ? null : asNum(it.unit_factor),
      baseQty: it.base_qty == null || it.base_qty === "" ? null : asNum(it.base_qty),
      priorBase,
      unitPrice,
      wantedEntered: byItems ? (wanted[itemId] || 0) : null,
      moneyRemain: remain,
    });
    if (slice.base < 0.0001) continue;
    // Fix 932: goods that were already sold when they are sent back are a shortage; the next stock that arrives gives them their cost.
    value += await applyStockOut(sql, itemId, slice.base, ref, date, "Debit note return", { sourceType: "Debit note", sourceId: noteId || "", trackShortage: Boolean(noteId) });
    if (byItems) wanted[itemId] = Math.max(0, wanted[itemId] - slice.entered);
    else remain = money(remain - slice.entered * unitPrice);
  }
  if (byItems && Object.entries(wanted).some(([id, qty]) => qty > 0.0001 && !items.find((it) => asStr(it.item_id) === id)?.is_service)) {
    throw new Error("The returned stock quantity exceeds the quantity remaining on the bill.");
  }
  return money(value);
}

