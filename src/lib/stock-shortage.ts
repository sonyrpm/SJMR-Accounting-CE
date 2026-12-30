/**
 * Sales that go out before the stock exists (Fix 120).
 *
 * When negative stock is allowed, an invoice may sell more than is on hand. The quantity that was not on hand is a SHORTAGE: its cost of sales
 * is provisional (the last known cost, or nothing when the item was never bought). When stock is received later, the shortage is settled:
 * the received goods cover the sale at their real cost, the difference is posted as its own journal (Dr / Cr Cost of sales, Cr / Dr Inventory)
 * dated when the cost became known, and the stock movement of the sale gets the final cost. No posted journal is ever edited: the correction
 * is a new entry, and it can be reversed like any other.
 *
 * Fix 932: goods sent back to a vendor (debit note) after that stock was already sold are the same thing: what was not on hand is a
 * shortage too, and the stock that arrives later covers it. Its cost difference belongs to Purchase Returns, where the debit note put it.
 *
 * And goods on hand always cover an open shortage, whatever brought them: a purchase, a stock adjustment, a customer return, or a sale that
 * was changed or deleted. So an item never has goods on the shelf and an open shortage at the same time.
 *
 * Quantities stay as they were: a shortage is already in `items.stock_qty` as a negative part. Only the cost is trued up.
 * Invariant kept by this file: item quantity = quantity in the cost layers - open shortage quantity (FIFO), and Inventory in the ledger
 * equals the stock valuation after every settlement.
 */
import type { Sql } from "@/lib/db";
import { asNum, asStr } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { money, money4, moneyHalfUnit } from "@/lib/money";
import { AC, postJournalEntry, reverseJournalBySource } from "@/lib/journal";
import { writeAudit } from "@/lib/staff";

const EPS = 0.0000001;

/** Source type of the journals this file posts. */
export const COST_ADJUST_SOURCE = "CostReconciliation";

export type OpenShortage = {
  id: string;
  itemId: string;
  moveId: string;
  ref: string;
  sourceType: string;
  sourceId: string;
  date: string;
  qtyOpen: number;
  unitCost: number;
};

export type SettlePart = {
  shortageId: string;
  qty: number;
  /** Cost of the covered quantity at the cost of the stock received. */
  amount: number;
  /** What the sale already carried for that quantity. */
  provisional: number;
  /** amount - provisional: positive = more cost of sales. */
  adjust: number;
  /** The later of the sale date and the receipt date: a correction never lands before the sale it corrects. */
  date: string;
};

/** Oldest shortage first. Pure. */
export function planSettlement(open: OpenShortage[], incomingQty: number, unitCost: number, receiptDate: string): SettlePart[] {
  const sorted = [...open].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  let left = money4(incomingQty);
  let worth = money(incomingQty * unitCost);
  const parts: SettlePart[] = [];
  for (const s of sorted) {
    if (left <= EPS) break;
    if (s.qtyOpen <= EPS) continue;
    const qty = money4(Math.min(s.qtyOpen, left));
    left = money4(left - qty);
    // The part that uses up the receipt takes what is left of its value, so no fils stay behind (Fix 932).
    const amount = left <= EPS ? worth : money(qty * unitCost);
    worth = money(worth - amount);
    const provisional = money(qty * s.unitCost);
    parts.push({
      shortageId: s.id,
      qty,
      amount,
      provisional,
      adjust: money(amount - provisional),
      date: receiptDate > s.date ? receiptDate : s.date,
    });
  }
  return parts;
}

type ShortageRow = {
  id: string;
  item_id: string;
  move_id: string;
  source_type: string;
  source_id: string;
  source_ref: string;
  short_date: string;
  qty_open: number;
  unit_cost: number;
};

function mapOpen(row: ShortageRow): OpenShortage {
  return {
    id: asStr(row.id),
    itemId: asStr(row.item_id),
    moveId: asStr(row.move_id),
    ref: asStr(row.source_ref),
    sourceType: asStr(row.source_type),
    sourceId: asStr(row.source_id),
    date: asStr(row.short_date).slice(0, 10),
    qtyOpen: asNum(row.qty_open),
    unitCost: asNum(row.unit_cost),
  };
}

/** A sale took `qty` more than was on hand. `unitCost` is the provisional cost that the sale posted for that quantity. */
export async function recordShortage(
  sql: Sql,
  a: { itemId: string; moveId: string; qty: number; unitCost: number; ref: string; date: string; sourceType: string; sourceId: string },
) {
  const qty = money4(a.qty);
  if (qty <= EPS) return "";
  const id = nid();
  await sql.query(
    `insert into stock_shortages (id, item_id, move_id, source_type, source_id, source_ref, short_date, qty_short, qty_open, unit_cost, amount)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10)`,
    [id, a.itemId, a.moveId || null, a.sourceType || null, a.sourceId || null, a.ref, a.date, qty, money4(a.unitCost), money(qty * a.unitCost)],
  );
  return id;
}

export async function openShortages(sql: Sql, itemId: string): Promise<OpenShortage[]> {
  const rows = await sql.query<ShortageRow>(
    `select id, item_id, coalesce(move_id,'') as move_id, coalesce(source_type,'') as source_type, coalesce(source_id,'') as source_id,
            coalesce(source_ref,'') as source_ref, coalesce(short_date,'') as short_date, qty_open, unit_cost
     from stock_shortages where item_id = $1 and qty_open > 0.0000001 order by short_date, created_at, id`,
    [itemId],
  );
  return rows.map(mapOpen);
}

type Receipt = { ref: string; sourceType: string; sourceId: string; unitCost: number; layerId: string };

/** The shortage of a debit note (goods sent back to the vendor), not of a sale. */
const isVendorReturn = (sourceType: string) => sourceType === "Debit note";

/** One covered part of one shortage: sub-ledger, the sale's movement cost, the adjustment journal, the settle row and the audit line. */
async function applySettlement(sql: Sql, s: OpenShortage, part: SettlePart, receipt: Receipt) {
  const settleId = nid();
  await sql.query("update stock_shortages set qty_open = $1 where id = $2", [money4(Math.max(0, s.qtyOpen - part.qty)), s.id]);
  // The stock movement of the sale now carries the final cost (the posted journals are untouched; the adjustment below is a new entry).
  if (s.moveId) {
    const move = await sql.query<{ quantity: number; cost_amount: number }>(
      "select quantity, coalesce(cost_amount, 0) as cost_amount from stock_movements where id = $1",
      [s.moveId],
    );
    if (move[0] && asNum(move[0].quantity) > EPS) {
      const total = money(asNum(move[0].cost_amount) + part.adjust);
      await sql.query("update stock_movements set cost_amount = $1, unit_cost = $2 where id = $3", [total, money4(total / asNum(move[0].quantity)), s.moveId]);
    }
  }
  if (receipt.layerId) {
    const layer = await sql.query<{ qty_left: number; value_left: number }>("select qty_left, value_left from stock_layers where id = $1", [receipt.layerId]);
    if (layer[0]) {
      const left = money4(asNum(layer[0].qty_left) - part.qty);
      await sql.query("update stock_layers set qty_left = $1, value_left = $2 where id = $3", [
        Math.max(0, left),
        left <= EPS ? 0 : money(asNum(layer[0].value_left) - part.amount),
        receipt.layerId,
      ]);
      await sql.query(
        `insert into stock_alloc (id, item_id, issue_ref, issue_move_id, layer_id, qty, unit_cost, value, source_type, source_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [nid(), s.itemId, s.ref, s.moveId || null, receipt.layerId, part.qty, money4(receipt.unitCost), part.amount, s.sourceType || null, s.sourceId || null],
      );
    }
  }
  let voucherId = "";
  if (Math.abs(part.adjust) >= moneyHalfUnit()) {
    const more = part.adjust > 0;
    const amount = Math.abs(part.adjust);
    const back = isVendorReturn(s.sourceType);
    const cost = { code: back ? AC.PURCHASE_RETURNS : AC.COGS, narration: back ? "Purchase return, difference to cost" : "Cost of goods sold" };
    const posted = await postJournalEntry(sql, {
      date: part.date,
      refNo: s.ref,
      narration: `${back ? "Vendor return cost" : "Cost of sales"} reconciled: ${s.ref}, ${part.qty} unit(s) now costed at ${money4(receipt.unitCost)} (stock received ${receipt.ref}); was ${money4(s.unitCost)}`,
      sourceType: COST_ADJUST_SOURCE,
      sourceId: settleId,
      createdBy: "System (stock cost reconciliation)",
      lines: [
        more ? { ...cost, debit: amount } : { code: AC.INVENTORY, debit: amount, narration: "Inventory" },
        more ? { code: AC.INVENTORY, credit: amount, narration: "Inventory" } : { ...cost, credit: amount },
      ],
    });
    voucherId = posted.id;
  }
  await sql.query(
    `insert into stock_shortage_settles (id, shortage_id, kind, qty, unit_cost, amount, adjust, source_type, source_id, source_ref, layer_id, voucher_id, settle_date)
     values ($1,$2,'COST',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [settleId, s.id, part.qty, money4(receipt.unitCost), part.amount, part.adjust, receipt.sourceType || null, receipt.sourceId || null, receipt.ref, receipt.layerId || null, voucherId || null, part.date],
  );
  await writeAudit(sql, null, {
    action: "STOCK_COST_RECONCILED",
    entityType: isVendorReturn(s.sourceType) ? "DebitNote" : "Invoice",
    entityId: s.sourceId,
    entityNo: s.ref,
    amount: part.adjust,
    notes: `${part.qty} unit(s) ${isVendorReturn(s.sourceType) ? "sent back" : "sold"} before stock existed; costed ${part.amount} from ${receipt.ref} (was ${part.provisional}); adjustment ${part.adjust}`,
  });
}

/**
 * Stock was received (a purchase): cover the open shortages of the item, oldest first, at the cost of this receipt.
 * FIFO: `layerId` is the layer that was just created; the covered quantity is taken from it, like any issue.
 */
export async function settleShortagesForReceipt(
  sql: Sql,
  a: { itemId: string; qty: number; unitCost: number; ref: string; date: string; sourceType: string; sourceId: string; layerId?: string },
): Promise<number> {
  const open = await openShortages(sql, a.itemId);
  if (!open.length) return 0;
  const byId = new Map(open.map((s) => [s.id, s]));
  const parts = planSettlement(open, a.qty, a.unitCost, a.date.slice(0, 10));
  let covered = 0;
  for (const part of parts) {
    covered = money4(covered + part.qty);
    await applySettlement(sql, byId.get(part.shortageId)!, part, {
      ref: a.ref,
      sourceType: a.sourceType,
      sourceId: a.sourceId,
      unitCost: a.unitCost,
      layerId: a.layerId || "",
    });
  }
  return covered;
}

/** A credit note takes goods back from a sale that still had a shortage: those units never existed, so the shortage shrinks instead of stock being added. */
export async function cancelShortageByReturn(
  sql: Sql,
  a: { invoiceId: string; itemId: string; qty: number; noteId: string; noteRef: string; date: string },
): Promise<number> {
  if (!a.invoiceId) return 0;
  const rows = await sql.query<ShortageRow>(
    `select id, item_id, coalesce(move_id,'') as move_id, coalesce(source_type,'') as source_type, coalesce(source_id,'') as source_id,
            coalesce(source_ref,'') as source_ref, coalesce(short_date,'') as short_date, qty_open, unit_cost
     from stock_shortages where source_id = $1 and item_id = $2 and qty_open > 0.0000001 order by short_date, created_at, id`,
    [a.invoiceId, a.itemId],
  );
  let left = money4(a.qty);
  let cancelled = 0;
  for (const row of rows) {
    if (left <= EPS) break;
    const take = money4(Math.min(asNum(row.qty_open), left));
    await sql.query("update stock_shortages set qty_open = $1 where id = $2", [money4(Math.max(0, asNum(row.qty_open) - take)), asStr(row.id)]);
    await sql.query(
      `insert into stock_shortage_settles (id, shortage_id, kind, qty, unit_cost, amount, adjust, source_type, source_id, source_ref, settle_date)
       values ($1,$2,'RETURN',$3,0,0,0,'Credit note',$4,$5,$6)`,
      [nid(), asStr(row.id), take, a.noteId || null, a.noteRef, a.date],
    );
    left = money4(left - take);
    cancelled = money4(cancelled + take);
  }
  return cancelled;
}

/**
 * What a customer return gives back (Fix 932). Units of the sale that were never covered by stock go back at the provisional cost the sale
 * carried for them; the others at the cost of the units that were really issued. Null when every unit of the sale had stock (the usual case).
 */
export async function returnedCost(sql: Sql, a: { invoiceId: string; itemId: string; qty: number; issuedQty: number; issuedCost: number }): Promise<{ cost: number; goodsUnit: number } | null> {
  if (!a.invoiceId) return null;
  const rows = await sql.query<{ qty_open: number; unit_cost: number; taken: number }>(
    `select s.qty_open, s.unit_cost, coalesce((select sum(t.qty) from stock_shortage_settles t where t.shortage_id = s.id and t.kind = 'RETURN'), 0) as taken
     from stock_shortages s where s.source_id = $1 and s.item_id = $2 order by s.short_date, s.created_at, s.id`,
    [a.invoiceId, a.itemId],
  );
  const missing = rows.reduce((sum, r) => sum + asNum(r.qty_open) + asNum(r.taken), 0);
  if (missing <= EPS) return null;
  const value = rows.reduce((sum, r) => sum + (asNum(r.qty_open) + asNum(r.taken)) * asNum(r.unit_cost), 0);
  const real = a.issuedQty - missing;
  let left = money4(a.qty);
  let cost = 0;
  for (const row of rows) {
    const take = money4(Math.min(asNum(row.qty_open), left));
    if (take <= EPS) continue;
    cost = money(cost + money(take * asNum(row.unit_cost)));
    left = money4(left - take);
  }
  const goodsUnit = real > EPS ? Math.max(0, a.issuedCost - value) / real : a.issuedQty > EPS ? a.issuedCost / a.issuedQty : 0;
  return { cost: money(cost + money(left * goodsUnit)), goodsUnit };
}

/** The sale is edited or deleted: reverse every correction posted for it (new reversing entries), then forget its shortages. Returns the items. */
export async function undoShortagesOfSale(sql: Sql, saleId: string): Promise<string[]> {
  if (!saleId) return [];
  const rows = await sql.query<{ id: string; item_id: string }>("select id, item_id from stock_shortages where source_id = $1", [saleId]);
  // Goods a credit note took back against this shortage were never on the shelf. Without the sale they would appear from nowhere.
  const back = await sql.query<{ ref: string }>(
    `select coalesce(t.source_ref, '') as ref from stock_shortage_settles t join stock_shortages s on s.id = t.shortage_id
     where s.source_id = $1 and t.kind = 'RETURN' and t.qty > 0.0000001 limit 1`,
    [saleId],
  );
  if (back[0]) {
    throw new Error(
      `Credit note ${asStr(back[0].ref)} took back goods of this invoice that went out before their stock arrived. Delete that credit note first, change the invoice, then enter the credit note again. Nothing was changed.`,
    );
  }
  for (const row of rows) {
    const settles = await sql.query<{ id: string; kind: string; voucher_id: string }>(
      "select id, kind, coalesce(voucher_id,'') as voucher_id from stock_shortage_settles where shortage_id = $1",
      [asStr(row.id)],
    );
    for (const settle of settles) {
      if (asStr(settle.kind) === "COST" && asStr(settle.voucher_id)) await reverseJournalBySource(sql, COST_ADJUST_SOURCE, asStr(settle.id));
    }
    await sql.query("delete from stock_shortage_settles where shortage_id = $1", [asStr(row.id)]);
    await sql.query("delete from stock_shortages where id = $1", [asStr(row.id)]);
  }
  return rows.map((row) => asStr(row.item_id));
}

/**
 * A credit note that cancelled shortage is edited or deleted: the shortage is open again.
 * Stock that arrived in the meantime covers it now (Fix 932, `coverFromLayers` / `coverFromAverage`): the purchase that brought it found
 * nothing open. Returns the items.
 */
export async function undoReturnsOfNote(sql: Sql, noteId: string): Promise<string[]> {
  if (!noteId) return [];
  const rows = await sql.query<{ id: string; shortage_id: string; qty: number; item_id: string }>(
    `select t.id, t.shortage_id, t.qty, coalesce(s.item_id, '') as item_id
     from stock_shortage_settles t left join stock_shortages s on s.id = t.shortage_id where t.kind = 'RETURN' and t.source_id = $1`,
    [noteId],
  );
  for (const row of rows) {
    await sql.query("update stock_shortages set qty_open = qty_open + $1 where id = $2", [asNum(row.qty), asStr(row.shortage_id)]);
    await sql.query("delete from stock_shortage_settles where id = $1", [asStr(row.id)]);
  }
  return rows.map((row) => asStr(row.item_id));
}

/** The latest of the given days: a correction never lands before the documents it belongs to. */
const latestDay = (...days: string[]) => days.map((day) => day.slice(0, 10)).sort().pop() || "";

/** The day lies in a closed financial year: the books refuse new stock layers and cost allocations there. */
export async function inClosedYear(sql: Sql, day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const table = await sql.query<{ t: string | null }>("select to_regclass('year_end_periods')::text as t");
  if (!table[0]?.t) return false;
  return Boolean((await sql.query("select 1 as x from year_end_periods where status = 'CLOSED' and $1::date between start_date and end_date limit 1", [day]))[0]);
}

/** FIFO (Fix 932): open shortages take their cost from the layers that are on hand now, oldest sale and oldest layer first. Returns the quantity. */
export async function coverFromLayers(sql: Sql, itemId: string, day: string): Promise<number> {
  let covered = 0;
  for (const s of await openShortages(sql, itemId)) {
    const layers = await sql.query<{ id: string; qty_left: number; unit_cost: number; value_left: number; layer_date: string; source_ref: string; source_type: string; source_id: string }>(
      `select id, qty_left, unit_cost, value_left, coalesce(layer_date, '') as layer_date, coalesce(source_ref, '') as source_ref,
              coalesce(source_type, '') as source_type, coalesce(source_id, '') as source_id
       from stock_layers where item_id = $1 and qty_left > 0.0000001 order by layer_date, seq, id`,
      [itemId],
    );
    for (const layer of layers) {
      if (s.qtyOpen <= EPS) break;
      const date = asStr(layer.layer_date).slice(0, 10);
      if ((await inClosedYear(sql, s.date)) && (await inClosedYear(sql, date))) continue;
      const have = asNum(layer.qty_left);
      const qty = money4(Math.min(have, s.qtyOpen));
      const amount = have - qty <= EPS ? money(layer.value_left) : money(qty * asNum(layer.unit_cost));
      const provisional = money(qty * s.unitCost);
      await applySettlement(
        sql,
        s,
        { shortageId: s.id, qty, amount, provisional, adjust: money(amount - provisional), date: latestDay(s.date, date, day) },
        { ref: asStr(layer.source_ref) || "stock on hand", sourceType: asStr(layer.source_type), sourceId: asStr(layer.source_id), unitCost: asNum(layer.unit_cost), layerId: asStr(layer.id) },
      );
      s.qtyOpen = money4(Math.max(0, s.qtyOpen - qty));
      covered = money4(covered + qty);
    }
  }
  return covered;
}

/**
 * Moving average (Fix 932): `qty` is the new quantity on hand and `value` what the Inventory account holds for it. The open shortages are
 * inside both as a negative part at their provisional cost, so the goods really there are qty + open, worth value + provisional. They cover
 * the shortages at that average. Returns the new average cost, or null when no goods are there.
 */
export async function coverFromAverage(sql: Sql, itemId: string, qty: number, value: number, date: string, takingBack = false): Promise<number | null> {
  const open = await openShortages(sql, itemId);
  const there = money4(open.reduce((sum, s) => sum + s.qtyOpen, qty));
  if (there < -0.0001 && takingBack) throw new Error("This receipt cannot be reversed because the quantity was already issued.");
  if (there <= 0.0001) return null;
  const worth = money(open.reduce((sum, s) => sum + money(s.qtyOpen * s.unitCost), value));
  if (worth < -0.05 && takingBack) throw new Error("This receipt cannot be reversed because the stock value would go negative.");
  const unit = Math.max(0, worth) / there;
  const byId = new Map(open.map((s) => [s.id, s]));
  let left = Math.max(0, worth);
  // No single receipt gave this cost: a purchase stays free to change by the rules of the average.
  for (const part of planSettlement(open, there, unit, date)) {
    left = money(left - part.amount);
    await applySettlement(sql, byId.get(part.shortageId)!, part, { ref: "stock on hand", sourceType: "Stock on hand", sourceId: "", unitCost: unit, layerId: "" });
  }
  return qty > 0.0001 ? money4(Math.max(0, left) / qty) : money4(unit);
}

/** A receipt that covered a sale cannot be deleted or changed while that sale stands: its goods are in that sale. */
export async function assertReceiptNotSettled(sql: Sql, receiptId: string) {
  if (!receiptId) return;
  const rows = await sql.query<{ source_ref: string; source_type: string }>(
    `select coalesce(s.source_ref, '') as source_ref, coalesce(s.source_type, '') as source_type
     from stock_shortage_settles t join stock_shortages s on s.id = t.shortage_id
     where t.kind = 'COST' and t.source_id = $1 limit 1`,
    [receiptId],
  );
  if (rows[0]) {
    const back = isVendorReturn(asStr(rows[0].source_type));
    throw new Error(
      `This stock receipt covered ${back ? "goods sent back to a vendor" : "a sale made"} before the stock arrived (${asStr(rows[0].source_ref) || (back ? "a debit note" : "an invoice")}). Delete or change that ${back ? "debit note" : "invoice"} first. Nothing was changed.`,
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// Sales saved before this fix that went out with no cost while stock was short and were covered by a later purchase.
// The stock movements say what happened: replay them per item, in order, and list what a settlement would have done.
// ---------------------------------------------------------------------------------------------------------------------------------------

export type HistMove = {
  id: string;
  type: "IN" | "OUT";
  qty: number;
  unitCost: number;
  costAmount: number;
  date: string;
  sourceType: string;
  sourceId: string;
  ref: string;
  /** FIFO: value taken from cost layers by this issue (the rest was provisional). */
  allocValue: number;
};

export type Cover = { inMoveId: string; receiptId: string; receiptRef: string; receiptDate: string; qty: number; unitCost: number };

export type Candidate = {
  moveId: string;
  saleId: string;
  saleRef: string;
  date: string;
  qtyShort: number;
  provUnit: number;
  covers: Cover[];
  qtyCovered: number;
  qtyCancelled: number;
};

/** Pure. `tracked` = movements whose shortage the program already recorded (nothing to find there). `noteInvoice` = credit note id -> invoice id. */
export function replayHistory(
  moves: HistMove[],
  opts: { method: "FIFO" | "MOVING_AVERAGE"; noteInvoice: Map<string, string>; tracked: Set<string>; opening?: number },
): { candidates: Candidate[]; endQty: number; avgCost: number } {
  // Stock that was on hand before the first movement (an item created with a quantity, an import) is not a shortage.
  let run = Math.max(0, opts.opening || 0);
  let avg = 0;
  const open: Array<Candidate & { left: number }> = [];
  const all: Candidate[] = [];
  for (const m of moves) {
    if (m.type === "OUT") {
      const short = money4(Math.max(0, m.qty - Math.max(run, 0)));
      if (short > EPS && m.sourceType === "Tax invoice" && !opts.tracked.has(m.id)) {
        const provAmount = opts.method === "FIFO" ? Math.max(0, m.costAmount - m.allocValue) : short * m.unitCost;
        const c: Candidate & { left: number } = {
          moveId: m.id,
          saleId: m.sourceId,
          saleRef: m.ref,
          date: m.date,
          qtyShort: short,
          provUnit: money4(provAmount / short),
          covers: [],
          qtyCovered: 0,
          qtyCancelled: 0,
          left: short,
        };
        open.push(c);
        all.push(c);
      }
      run = money4(run - m.qty);
      continue;
    }
    const before = run;
    run = money4(run + m.qty);
    if (run > 0.0001) avg = before < 0 ? m.unitCost : (before * avg + m.qty * m.unitCost) / run;
    if (m.sourceType === "Credit note") {
      const invoice = opts.noteInvoice.get(m.sourceId) || "";
      let left = m.qty;
      for (const c of open) {
        if (left <= EPS) break;
        if (c.left <= EPS || c.saleId !== invoice) continue;
        const take = money4(Math.min(c.left, left));
        c.left = money4(c.left - take);
        c.qtyCancelled = money4(c.qtyCancelled + take);
        left = money4(left - take);
      }
    } else if (m.sourceType === "Purchase") {
      let left = m.qty;
      for (const c of open) {
        if (left <= EPS) break;
        if (c.left <= EPS) continue;
        const take = money4(Math.min(c.left, left));
        c.covers.push({ inMoveId: m.id, receiptId: m.sourceId, receiptRef: m.ref, receiptDate: m.date, qty: take, unitCost: m.unitCost });
        c.qtyCovered = money4(c.qtyCovered + take);
        c.left = money4(c.left - take);
        left = money4(left - take);
      }
    }
  }
  return { candidates: all, endQty: run, avgCost: money4(avg) };
}

export type ScanRow = Candidate & {
  itemId: string;
  itemName: string;
  provisional: number;
  trueCost: number;
  adjust: number;
  qtyStillShort: number;
  problem: string;
};

type MoveRow = {
  id: string; item_id: string; type: string; quantity: number; unit_cost: number; cost_amount: number; move_date: string;
  source_type: string; source_id: string; reference: string; alloc_value: number;
};

/** Read-only. What a settlement would do for sales that were saved before shortages were tracked. */
export async function scanLegacyShortages(sql: Sql, method: "FIFO" | "MOVING_AVERAGE") {
  const rows = await sql.query<MoveRow>(
    `select m.id, m.item_id, m.type, m.quantity, coalesce(m.unit_cost, 0) as unit_cost, coalesce(m.cost_amount, 0) as cost_amount,
            m.move_date::text as move_date, coalesce(m.source_type, '') as source_type, coalesce(m.source_id, '') as source_id,
            coalesce(m.reference, '') as reference,
            coalesce((select sum(a.value) from stock_alloc a where a.issue_move_id = m.id), 0) as alloc_value
     from stock_movements m join items i on i.id = m.item_id
     where coalesce(i.is_service, false) = false
     order by m.item_id, m.move_date, m.created_at, m.id`,
  );
  const tracked = new Set((await sql.query<{ move_id: string }>("select move_id from stock_shortages where move_id is not null")).map((r) => asStr(r.move_id)));
  const noteInvoice = new Map((await sql.query<{ id: string; invoice_id: string }>("select id, coalesce(invoice_id, '') as invoice_id from credit_notes")).map((r) => [asStr(r.id), asStr(r.invoice_id)]));
  const names = new Map((await sql.query<{ id: string; name: string; stock_qty: number }>("select id, name, stock_qty from items")).map((r) => [asStr(r.id), { name: asStr(r.name), qty: asNum(r.stock_qty) }]));
  const perItem = new Map<string, HistMove[]>();
  for (const r of rows) {
    const list = perItem.get(asStr(r.item_id)) || [];
    list.push({
      id: asStr(r.id),
      type: asStr(r.type) === "OUT" ? "OUT" : "IN",
      qty: asNum(r.quantity),
      unitCost: asNum(r.unit_cost),
      costAmount: asNum(r.cost_amount),
      date: asStr(r.move_date).slice(0, 10),
      sourceType: asStr(r.source_type),
      sourceId: asStr(r.source_id),
      ref: asStr(r.reference),
      allocValue: asNum(r.alloc_value),
    });
    perItem.set(asStr(r.item_id), list);
  }
  const out: ScanRow[] = [];
  const costFix = new Map<string, { avgCost: number; endQty: number; onHand: number }>();
  for (const [itemId, moves] of perItem) {
    const info = names.get(itemId) || { name: itemId, qty: 0 };
    const net = moves.reduce((sum, m) => sum + (m.type === "IN" ? m.qty : -m.qty), 0);
    const opening = Math.max(0, money4(info.qty - net));
    const replay = replayHistory(moves, { method, noteInvoice, tracked, opening });
    // The average can be put right only when the movements explain the whole quantity.
    if (opening <= 0.0001) costFix.set(itemId, { avgCost: replay.avgCost, endQty: replay.endQty, onHand: info.qty });
    for (const c of replay.candidates) {
      if (c.qtyCovered <= EPS && c.qtyCovered + c.qtyCancelled >= c.qtyShort - EPS) continue;
      const provisional = money(c.qtyCovered * c.provUnit);
      const trueCost = money(c.covers.reduce((sum, cover) => sum + cover.qty * cover.unitCost, 0));
      let problem = "";
      if (c.qtyCovered <= EPS) problem = "No stock has been received for this sale yet.";
      out.push({
        ...c,
        itemId,
        itemName: info.name,
        provisional,
        trueCost,
        adjust: money(trueCost - provisional),
        qtyStillShort: money4(Math.max(0, c.qtyShort - c.qtyCovered - c.qtyCancelled)),
        problem,
      });
    }
  }
  out.sort((a, b) => a.date.localeCompare(b.date) || a.saleRef.localeCompare(b.saleRef));
  return { rows: out, costFix };
}

/**
 * Post the corrections for the chosen sales (by stock movement id). Each one becomes a recorded shortage settled at the cost of the stock
 * that covered it, exactly like a new sale would have been. Nothing posted is edited; every correction is its own journal.
 */
export async function postLegacyReconciliation(
  sql: Sql,
  method: "FIFO" | "MOVING_AVERAGE",
  moveIds: string[],
): Promise<{ posted: number; adjust: number; skipped: Array<{ ref: string; reason: string }> }> {
  const { rows, costFix } = await scanLegacyShortages(sql, method);
  const wanted = new Set(moveIds);
  const skipped: Array<{ ref: string; reason: string }> = [];
  let posted = 0;
  let adjust = 0;
  const touched = new Set<string>();
  for (const row of rows) {
    if (!wanted.has(row.moveId)) continue;
    if (row.qtyCovered <= EPS) {
      skipped.push({ ref: row.saleRef, reason: row.problem || "Nothing to correct yet." });
      continue;
    }
    // FIFO: the covering receipt's cost layer must still hold the quantity (later sales did not use it already).
    const layers = new Map<string, string>();
    let layerProblem = "";
    if (method === "FIFO") {
      for (const cover of row.covers) {
        const layer = await sql.query<{ id: string; qty_left: number }>(
          "select id, qty_left from stock_layers where item_id = $1 and source_id = $2 order by seq limit 1",
          [row.itemId, cover.receiptId],
        );
        if (!layer[0] || asNum(layer[0].qty_left) + EPS < cover.qty) layerProblem = `Stock received on ${cover.receiptRef} was already used by later sales. Edit the later invoices in date order first.`;
        else layers.set(cover.inMoveId, asStr(layer[0].id));
      }
    }
    if (layerProblem) {
      skipped.push({ ref: row.saleRef, reason: layerProblem });
      continue;
    }
    const shortageId = await recordShortage(sql, {
      itemId: row.itemId,
      moveId: row.moveId,
      qty: row.qtyShort,
      unitCost: row.provUnit,
      ref: row.saleRef,
      date: row.date,
      sourceType: "Tax invoice",
      sourceId: row.saleId,
    });
    let open = row.qtyShort;
    if (row.qtyCancelled > EPS) {
      open = money4(open - row.qtyCancelled);
      await sql.query("update stock_shortages set qty_open = $1 where id = $2", [open, shortageId]);
    }
    for (const cover of row.covers) {
      const s: OpenShortage = { id: shortageId, itemId: row.itemId, moveId: row.moveId, ref: row.saleRef, sourceType: "Tax invoice", sourceId: row.saleId, date: row.date, qtyOpen: open, unitCost: row.provUnit };
      const amount = money(cover.qty * cover.unitCost);
      const provisional = money(cover.qty * row.provUnit);
      await applySettlement(
        sql,
        s,
        { shortageId, qty: cover.qty, amount, provisional, adjust: money(amount - provisional), date: cover.receiptDate > row.date ? cover.receiptDate : row.date },
        { ref: cover.receiptRef, sourceType: "Purchase", sourceId: cover.receiptId, unitCost: cover.unitCost, layerId: layers.get(cover.inMoveId) || "" },
      );
      open = money4(Math.max(0, open - cover.qty));
      adjust = money(adjust + (amount - provisional));
    }
    touched.add(row.itemId);
    posted += 1;
  }
  // Average cost: the old rule counted the negative quantity as stock and inflated the average. Put it where the history says it belongs.
  for (const itemId of touched) {
    const fix = costFix.get(itemId);
    if (method === "MOVING_AVERAGE" && fix && Math.abs(fix.endQty - fix.onHand) <= 0.0001 && fix.endQty > 0.0001) {
      await sql.query("update items set cost_price = $1 where id = $2", [fix.avgCost, itemId]);
    }
    if (method === "FIFO") {
      const { refreshCarryingCost } = await import("@/lib/stock");
      await refreshCarryingCost(sql, itemId);
    }
  }
  return { posted, adjust, skipped };
}
