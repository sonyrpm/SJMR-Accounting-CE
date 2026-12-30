import { ensureFeatureTables } from "../../desktop/feature-schema.mjs";
import type { Sql } from "@/lib/db";
import { asNum, asStr, withTx } from "@/lib/app-db";
import { nid } from "@/lib/ids";
import { chooseFactor } from "@/lib/item-units";
import { money, money4, moneyHalfUnit } from "@/lib/money";
import { isUniqueViolation } from "@/lib/server/helpers";
import { verifyPassword } from "@/lib/password";
import { hasPerm } from "@/lib/permissions";
import { writeAudit } from "@/lib/staff";
import { isLanSql, verifyLanHiSec } from "@/lib/lan-sql";
import type { Staff } from "@/lib/types";
import { resolveAccount, postJournalEntry, reverseJournalBySource } from "@/lib/journal";
import { applyStockIn, applyStockOut, ensureStockSchema, reverseStockRef, stockValuationMethod } from "@/lib/stock";
import { openShortages } from "@/lib/stock-shortage";
import { applyLayerValue, type Layer } from "@/lib/stock-cost";
import {
  INVENTORY_CODE,
  planAdjustment,
  type AdjustMode,
  type AdjustPurpose,
  type PlanInput,
  type PlanLineInput,
  type PlannedLine,
  type QtyEntry,
  type TaxDecision,
} from "@/lib/inventory-adjust-model";

export const ADJUST_SOURCE = "Inventory adjustment";

export type AdjustDraft = {
  id?: string;
  clientRequestId?: string;
  date: string;
  mode: AdjustMode;
  purpose: AdjustPurpose;
  qtyEntry: QtyEntry;
  accountCode: string;
  customerId?: string;
  jobId?: string;
  memo: string;
  taxDecision?: TaxDecision | string;
  taxNote?: string;
  taxRef?: string;
  acknowledgeZero?: boolean;
  allowMixedAccounts?: boolean;
  lines: Array<{
    itemId: string;
    enteredUnit?: string;
    enteredQty: number;
    snapshotBase: number;
    targetValue?: number | null;
    receiveUnitCost?: number | null;
    accountCode?: string;
    jobId?: string;
    lineMemo?: string;
  }>;
};

type LoadedLine = PlanLineInput & { lineMemo: string };

export async function ensureAdjustTables(sql: Sql) {
  await ensureFeatureTables(sql);
  await ensureStockSchema(sql);
  const extras = [
    "alter table settings add column if not exists adj_prefix text not null default 'ADJ-'",
    "alter table settings add column if not exists next_adj_no integer not null default 1",
    "alter table settings add column if not exists adj_defaults text not null default '{}'",
    "alter table settings add column if not exists adj_reclaim text not null default ''",
    "alter table items add column if not exists item_kind text not null default 'INVENTORY'",
    "alter table items add column if not exists is_active boolean not null default true",
    "alter table inventory_adjustments add column if not exists alloc_seq integer",
  ];
  for (const text of extras) await sql.query(text);
  await sql.query("drop index if exists inventory_adjustments_ref_uidx");
  await sql.query("create unique index if not exists inventory_adjustments_active_ref_uidx on inventory_adjustments (reference_no) where status <> 'DELETED'");
  await sql.query(`
    update inventory_adjustments h
    set alloc_seq = s.n
    from (
      select id,
        (select coalesce(max(alloc_seq), 0) from inventory_adjustments where alloc_seq is not null)
          + row_number() over (order by created_at nulls last, id) as n
      from inventory_adjustments
      where alloc_seq is null
    ) s
    where h.id = s.id
  `);
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function isoDate(value: unknown) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const text = String(value || "");
  const match = text.match(/\d{4}-\d{2}-\d{2}/);
  if (match) return match[0];
  const parsed = new Date(text);
  if (text && !Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return text.slice(0, 10);
}

function isoStamp(value: unknown) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  const text = String(value || "").trim();
  if (!text) return "1970-01-01T00:00:00.000Z";
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return `${text}T23:59:59.999Z`;
  const parsed = new Date(text);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  return "1970-01-01T00:00:00.000Z";
}

async function carrying(sql: Sql, itemId: string, method: "FIFO" | "MOVING_AVERAGE") {
  const item = await sql.query<{ stock_qty: number; cost_price: number }>(
    "select stock_qty, cost_price from items where id = $1",
    [itemId],
  );
  const qty = asNum(item[0]?.stock_qty);
  const unit = asNum(item[0]?.cost_price);
  if (method === "FIFO") {
    const rows = await sql.query<{ value: number }>(
      "select coalesce(sum(value_left), 0) as value from stock_layers where item_id = $1 and qty_left > 0.0000001",
      [itemId],
    );
    const layers = await sql.query<{ n: number }>(
      "select count(*)::int as n from stock_layers where item_id = $1 and qty_left > 0.0000001",
      [itemId],
    );
    if (asNum(layers[0]?.n) > 0) return { qty, unit, value: money(rows[0]?.value) };
  }
  return { qty, unit, value: money(qty * unit) };
}

async function loadLayers(sql: Sql, itemId: string): Promise<Layer[]> {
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

async function laterMovement(sql: Sql, itemId: string, date: string, ownId: string, createdAt: unknown) {
  const stamp = isoStamp(createdAt);
  const day = isoDate(date);
  const moves = await sql.query<{ id: string; reference: string }>(
    `select id, coalesce(reference, '') as reference from stock_movements
     where item_id = $1
       and not (coalesce(source_id, '') = $2 and coalesce(source_type, '') = $3)
       and (move_date > $4::date or (move_date = $4::date and created_at > $5::timestamptz))
     limit 1`,
    [itemId, ownId, ADJUST_SOURCE, day, stamp],
  );
  if (moves[0]) return asStr(moves[0].reference) || "a later stock movement";
  const values = await sql.query<{ adjustment_id: string }>(
    `select adjustment_id from stock_value_events
     where item_id = $1 and adjustment_id <> $2
       and (event_date > $3 or (event_date = $3 and created_at > $4::timestamptz))
     limit 1`,
    [itemId, ownId, day, stamp],
  );
  if (values[0]) return "a later value adjustment";
  return "";
}

async function loadFacts(
  sql: Sql,
  draft: AdjustDraft,
  ownId: string,
  createdAt: string,
  saved = new Map<string, { unit: string; factor: number }>(),
  lock = false,
) {
  const method = await stockValuationMethod(sql);
  const memos = new Map<string, string>();
  const lines: LoadedLine[] = [];
  const ids = [...draft.lines.map((line) => line.itemId)].sort();
  for (const id of ids) {
    if (lock) await sql.query("select id from items where id = $1 for update", [id]);
  }
  for (const line of draft.lines) {
    const rows = await sql.query<Record<string, unknown>>(
      `select id, coalesce(code, '') as code, name, coalesce(unit, '') as unit, stock_qty, cost_price,
              coalesce(is_service, false) as is_service, coalesce(item_kind, 'INVENTORY') as item_kind,
              coalesce(is_active, true) as is_active
       from items where id = $1`,
      [line.itemId],
    );
    const item = rows[0];
    if (!item) throw new Error("One of the selected items no longer exists. Nothing was posted.");
    let units: Array<{ unit: string; factor: number; isBase: boolean }> = [];
    const reg = await sql.query<{ n: string | null }>("select to_regclass('public.item_units') as n");
    if (reg[0]?.n) {
      const unitRows = await sql.query<{ unit_code: string; factor_to_base: number; is_base: boolean }>(
        `select unit_code, factor_to_base, is_base from item_units
         where item_id = $1 and retired_at is null and coalesce(active, true) = true`,
        [line.itemId],
      );
      units = unitRows.map((row) => ({ unit: asStr(row.unit_code), factor: asNum(row.factor_to_base), isBase: Boolean(row.is_base) }));
    }
    const snap = saved.get(line.itemId);
    const choice = chooseFactor({
      requestedUnit: line.enteredUnit || snap?.unit || asStr(item.unit),
      baseUnit: asStr(item.unit),
      savedUnit: snap?.unit,
      savedFactor: snap?.factor,
      hasSaved: Boolean(snap),
      active: units,
    });
    const held = await carrying(sql, line.itemId, method);
    const later = await laterMovement(sql, line.itemId, draft.date, ownId, createdAt);
    memos.set(line.itemId, String(line.lineMemo || ""));
    lines.push({
      itemId: line.itemId,
      code: asStr(item.code),
      name: asStr(item.name),
      kind: asStr(item.item_kind),
      isService: Boolean(item.is_service),
      active: Boolean(item.is_active),
      baseUnit: asStr(item.unit),
      enteredUnit: choice.ok ? choice.unit : String(line.enteredUnit || ""),
      factor: choice.ok ? choice.factor : 0,
      factorError: choice.ok ? "" : choice.error,
      enteredQty: asNum(line.enteredQty),
      snapshotBase: asNum(line.snapshotBase),
      onHand: held.qty,
      carryingUnit: held.unit,
      carryingValue: held.value,
      layers: await loadLayers(sql, line.itemId),
      targetValue: line.targetValue == null ? null : asNum(line.targetValue),
      receiveUnitCost: line.receiveUnitCost == null ? null : asNum(line.receiveUnitCost),
      accountCode: String(line.accountCode || draft.accountCode || ""),
      jobId: String(line.jobId || ""),
      hasLater: Boolean(later) && draft.date < todayIso(),
      lineMemo: String(line.lineMemo || ""),
    });
  }
  const input: PlanInput = {
    date: draft.date,
    today: todayIso(),
    mode: draft.mode,
    purpose: draft.purpose,
    qtyEntry: draft.qtyEntry,
    inventoryCode: INVENTORY_CODE,
    headerAccount: draft.accountCode,
    customerId: String(draft.customerId || ""),
    jobId: String(draft.jobId || ""),
    memo: draft.memo,
    taxDecision: (draft.taxDecision || "") as TaxDecision,
    taxNote: String(draft.taxNote || ""),
    taxRef: String(draft.taxRef || ""),
    acknowledgeZero: Boolean(draft.acknowledgeZero),
    blockNegative: true,
    method,
    lines,
  };
  return { input, memos };
}

async function applyValueDelta(sql: Sql, itemId: string, amount: number) {
  const delta = money(amount);
  if (Math.abs(delta) < moneyHalfUnit()) return;
  const method = await stockValuationMethod(sql);
  if (method !== "FIFO") {
    const row = await sql.query<{ stock_qty: number; cost_price: number }>(
      "select stock_qty, cost_price from items where id = $1",
      [itemId],
    );
    const qty = asNum(row[0]?.stock_qty);
    if (qty <= 0.0000001) throw new Error("There is no quantity left for a value change. Nothing was posted.");
    const next = money(qty * asNum(row[0]?.cost_price) + delta);
    if (next < -moneyHalfUnit()) throw new Error("That value would make the stock value negative. Nothing was posted.");
    await sql.query("update items set cost_price = $1 where id = $2", [money4(next / qty), itemId]);
    return;
  }
  let layers = await loadLayers(sql, itemId);
  if (!layers.length) {
    const row = await sql.query<{ stock_qty: number; cost_price: number }>(
      "select stock_qty, cost_price from items where id = $1",
      [itemId],
    );
    const qty = asNum(row[0]?.stock_qty);
    const unit = asNum(row[0]?.cost_price);
    if (qty <= 0.0000001) throw new Error("There is no quantity left for a value change. Nothing was posted.");
    const id = nid();
    await sql.query(
      `insert into stock_layers (id, item_id, source_ref, source_type, source_id, layer_date, seq, qty_in, qty_left, unit_cost, value_left)
       values ($1,$2,'aggregate-opening','Aggregate opening','','2000-01-01',0,$3,$3,$4,$5)`,
      [id, itemId, qty, money4(unit), money(qty * unit)],
    );
    layers = await loadLayers(sql, itemId);
  }
  const applied = applyLayerValue(layers, delta);
  if (!applied.ok) throw new Error(applied.error);
  for (const layer of applied.layers) {
    await sql.query("update stock_layers set value_left = $1, unit_cost = $2 where id = $3", [layer.value, layer.unitCost, layer.id]);
  }
  const value = money(applied.layers.reduce((sum, layer) => sum + layer.value, 0));
  const qty = applied.layers.reduce((sum, layer) => sum + layer.qty, 0);
  await sql.query("update items set cost_price = $1 where id = $2", [qty > 0.0000001 ? money4(value / qty) : 0, itemId]);
}

async function undoEffects(sql: Sql, id: string, reference: string) {
  const events = await sql.query<{ item_id: string; amount: number }>(
    "select item_id, amount from stock_value_events where adjustment_id = $1 order by created_at desc, id desc",
    [id],
  );
  for (const event of events) await applyValueDelta(sql, asStr(event.item_id), -asNum(event.amount));
  await sql.query("delete from stock_value_events where adjustment_id = $1", [id]);
  await reverseStockRef(sql, reference, ADJUST_SOURCE, id);
  await reverseJournalBySource(sql, ADJUST_SOURCE, id);
}

async function assertContext(sql: Sql, draft: AdjustDraft) {
  const customerId = String(draft.customerId || "").trim();
  if (customerId) {
    const rows = await sql.query<{ id: string }>("select id from customers where id = $1", [customerId]);
    if (!rows[0]) throw new Error("That customer was not found. Nothing was posted.");
  }
  const jobId = String(draft.jobId || "").trim();
  if (!jobId) return;
  const jobs = await sql.query<{ id: string; customer_id: string }>(
    "select id, coalesce(customer_id, '') as customer_id from jobs where id = $1",
    [jobId],
  );
  if (!jobs[0]) throw new Error("That job was not found. Nothing was posted.");
  if (customerId && asStr(jobs[0].customer_id) && asStr(jobs[0].customer_id) !== customerId) {
    throw new Error("That job belongs to a different customer. Nothing was posted.");
  }
}

async function allocateRef(sql: Sql) {
  const rows = await sql.query<{ prefix: string; n: number; reclaim: string }>(
    "select coalesce(adj_prefix, 'ADJ-') as prefix, coalesce(next_adj_no, 1) as n, coalesce(adj_reclaim, '') as reclaim from settings where id = 'company' for update",
  );
  const prefix = asStr(rows[0]?.prefix) || "ADJ-";
  const reclaim = asStr(rows[0]?.reclaim);
  if (reclaim) {
    const used = await sql.query<{ id: string }>(
      "select id from inventory_adjustments where reference_no = $1 and status <> 'DELETED'",
      [reclaim],
    );
    await sql.query("update settings set adj_reclaim = '' where id = 'company'");
    if (!used[0]) return reclaim;
  }
  let n = Math.max(1, asNum(rows[0]?.n) || 1);
  for (let i = 0; i < 40; i++) {
    const ref = `${prefix}${String(n).padStart(4, "0")}`;
    const used = await sql.query<{ id: string }>(
      "select id from inventory_adjustments where reference_no = $1 and status <> 'DELETED'",
      [ref],
    );
    if (!used[0]) {
      await sql.query("update settings set next_adj_no = $1 where id = 'company'", [n + 1]);
      return ref;
    }
    n += 1;
  }
  throw new Error("Could not allocate an adjustment number. Nothing was posted.");
}

function assertSingleAccount(draft: AdjustDraft) {
  if (draft.allowMixedAccounts) return;
  const header = draft.accountCode.trim();
  for (const line of draft.lines) {
    const code = String(line.accountCode || header).trim();
    if (code && code !== header) {
      throw new Error("The selected adjustment account does not match a line account. Nothing was posted.");
    }
  }
}

function stockSignature(input: {
  mode: string;
  purpose: string;
  qtyEntry: string;
  date: string;
  customerId: string;
  jobId: string;
  lines: Array<{ itemId: string; enteredUnit: string; factor: number; enteredQty: number; target: number | null; receiveUnitCost: number }>;
}) {
  return JSON.stringify({
    mode: input.mode,
    purpose: input.purpose,
    qtyEntry: input.qtyEntry,
    date: input.date,
    customerId: input.customerId,
    jobId: input.jobId,
    lines: [...input.lines]
      .map((line) => ({
        itemId: line.itemId,
        unit: line.enteredUnit,
        factor: line.factor,
        qty: money4(line.enteredQty),
        target: line.target == null ? null : money(line.target),
        cost: money4(line.receiveUnitCost || 0),
      }))
      .sort((a, b) => a.itemId.localeCompare(b.itemId)),
  });
}

async function journalFor(sql: Sql, draft: AdjustDraft, id: string, reference: string, lines: Array<{ accountCode: string; valueChange: number; jobId: string; code: string; name: string }>, actor: string) {
  const journal = [];
  for (const line of lines) {
    const amount = money(Math.abs(line.valueChange));
    if (amount < moneyHalfUnit()) continue;
    const narration = `${draft.purpose} ${line.code} ${line.name}`.trim();
    if (line.valueChange < 0) {
      journal.push({ code: line.accountCode, debit: amount, credit: 0, narration, jobId: line.jobId || null });
      journal.push({ code: INVENTORY_CODE, debit: 0, credit: amount, narration: "Inventory" });
    } else {
      journal.push({ code: INVENTORY_CODE, debit: amount, credit: 0, narration: "Inventory" });
      journal.push({ code: line.accountCode, debit: 0, credit: amount, narration, jobId: line.jobId || null });
    }
  }
  if (journal.length < 2) return "";
  const posted = await postJournalEntry(sql, {
    date: draft.date,
    voucherType: "STOCK ADJ",
    refNo: reference,
    narration: draft.memo.trim(),
    sourceType: ADJUST_SOURCE,
    sourceId: id,
    createdBy: actor || null,
    lines: journal,
  });
  return posted.id;
}

async function applyPlan(sql: Sql, draft: AdjustDraft, id: string, reference: string, planned: PlannedLine[], method: "FIFO" | "MOVING_AVERAGE") {
  const actual: PlannedLine[] = [];
  for (const line of planned) {
    const before = await carrying(sql, line.itemId, method);
    const wasShort = (await openShortages(sql, line.itemId)).length > 0;
    let qtyCost = 0;
    if (line.baseDelta < -0.0000001) {
      const cost = await applyStockOut(sql, line.itemId, Math.abs(line.baseDelta), reference, draft.date, draft.purpose, {
        blockNegative: true,
        sourceType: ADJUST_SOURCE,
        sourceId: id,
      });
      qtyCost = -money(cost || 0);
    } else if (line.baseDelta > 0.0000001) {
      const unit = line.baseDelta > 0 ? money4(Math.max(0, line.qtyCost) / line.baseDelta) : 0;
      // Fix 932: goods found in a count cover a sale that is still short, like any receipt.
      await applyStockIn(sql, line.itemId, line.baseDelta, unit, reference, draft.date, draft.purpose, true, {
        sourceType: ADJUST_SOURCE,
        sourceId: id,
        settleShortage: true,
      });
      qtyCost = money(line.baseDelta * unit);
    }
    let held = await carrying(sql, line.itemId, method);
    let residual = 0;
    if (draft.mode !== "QUANTITY") {
      residual = money(line.afterValue - held.value);
      if (Math.abs(residual) > moneyHalfUnit()) {
        await applyValueDelta(sql, line.itemId, residual);
        const lineId = nid();
        await sql.query(
          `insert into stock_value_events (id, item_id, adjustment_id, line_id, event_date, amount, before_value, after_value, method)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [lineId, line.itemId, id, lineId, draft.date, residual, held.value, money(held.value + residual), method],
        );
        held = await carrying(sql, line.itemId, method);
      }
    } else if (held.qty <= 0.0000001 && held.value > moneyHalfUnit()) {
      residual = money(-held.value);
      await applyValueDelta(sql, line.itemId, residual);
      held = await carrying(sql, line.itemId, method);
    }
    actual.push({
      ...line,
      beforeQty: before.qty,
      beforeValue: before.value,
      afterQty: held.qty,
      afterValue: held.value,
      qtyCost,
      residual,
      // Fix 932: while a sale was short, the goods found are booked at their own value; what they gave to that sale is its own entry.
      valueChange: wasShort ? money(qtyCost + residual) : money(held.value - before.value),
    });
  }
  return actual;
}

function intentKey(input: {
  mode: string;
  purpose: string;
  qtyEntry: string;
  date: string;
  account: string;
  customerId: string;
  jobId: string;
  lines: Array<{ itemId: string; enteredUnit: string; factor: number; enteredQty: number; target: number | null; receiveUnitCost: number; accountCode: string }>;
}) {
  return JSON.stringify({
    mode: input.mode,
    purpose: input.purpose,
    qtyEntry: input.qtyEntry,
    date: input.date,
    account: input.account,
    customerId: input.customerId,
    jobId: input.jobId,
    lines: [...input.lines]
      .map((line) => ({
        itemId: line.itemId,
        unit: line.enteredUnit,
        factor: line.factor,
        qty: line.enteredQty,
        target: line.target == null ? null : money(line.target),
        cost: money4(line.receiveUnitCost || 0),
        account: line.accountCode,
      }))
      .sort((a, b) => a.itemId.localeCompare(b.itemId)),
  });
}

async function insertLines(sql: Sql, id: string, lines: PlannedLine[], memos: Map<string, string>) {
  await sql.query("delete from inventory_adjustment_lines where adjustment_id = $1", [id]);
  let n = 1;
  for (const line of lines) {
    await sql.query(
      `insert into inventory_adjustment_lines (
         id, adjustment_id, item_id, line_no, entered_unit, factor, entered_qty, base_delta,
         before_qty, after_qty, before_value, after_value, qty_cost, value_residual, unit_cost_entered, account_code, line_memo, job_id
       ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [
        nid(), id, line.itemId, n, line.enteredUnit, line.factor, line.enteredQty, line.baseDelta,
        line.beforeQty, line.afterQty, line.beforeValue, line.afterValue, line.qtyCost, line.residual,
        line.receiveUnitCost, line.accountCode, memos.get(line.itemId) || "", line.jobId,
      ],
    );
    n += 1;
  }
}

export async function previewInventoryAdjustment(sql: Sql, draft: AdjustDraft) {
  await ensureAdjustTables(sql);
  await assertContext(sql, draft);
  const { input } = await loadFacts(sql, draft, String(draft.id || ""), "1970-01-01");
  const plan = planAdjustment(input);
  if (!plan.ok) throw new Error(plan.error);
  return { estimate: true, ...plan };
}

export async function postInventoryAdjustment(sql: Sql, draft: AdjustDraft, staff: Staff | null) {
  return withTx(sql, async () => {
    await ensureAdjustTables(sql);
    await assertContext(sql, draft);
    assertSingleAccount(draft);
    const actor = staff?.name || staff?.user_id || "";
    const requestId = String(draft.clientRequestId || "").trim();
    if (!draft.id && requestId) {
      const existing = await sql.query<{ id: string; reference_no: string }>(
        "select id, reference_no from inventory_adjustments where client_request_id = $1 and status = 'POSTED'",
        [requestId],
      );
      if (existing[0]) return { id: asStr(existing[0].id), reference: asStr(existing[0].reference_no), created: false, warnings: [] as string[] };
    }

    let id = String(draft.id || "").trim();
    let reference: string;
    let createdAt: string;
    if (id) {
      const headerRows = await sql.query<Record<string, unknown>>(
        "select * from inventory_adjustments where id = $1 for update",
        [id],
      );
      const header = headerRows[0];
      if (!header || asStr(header.status) !== "POSTED") throw new Error("That adjustment is not open. Nothing was posted.");
      reference = asStr(header.reference_no);
      createdAt = asStr(header.created_at);
      const storedLines = await sql.query<Record<string, unknown>>(
        "select * from inventory_adjustment_lines where adjustment_id = $1",
        [id],
      );
      const saved = new Map(storedLines.map((line) => [asStr(line.item_id), { unit: asStr(line.entered_unit), factor: asNum(line.factor) }]));
      const { input, memos } = await loadFacts(sql, draft, id, createdAt, saved, true);
      const mode = asStr(header.mode);
      const draftKey = intentKey({
        mode: draft.mode,
        purpose: draft.purpose,
        qtyEntry: draft.qtyEntry,
        date: draft.date,
        account: draft.accountCode,
        customerId: String(draft.customerId || ""),
        jobId: String(draft.jobId || ""),
        lines: input.lines.map((line) => ({
          itemId: line.itemId,
          enteredUnit: line.enteredUnit,
          factor: line.factor,
          enteredQty: line.enteredQty,
          target: draft.mode === "QUANTITY" ? null : line.targetValue,
          receiveUnitCost: line.receiveUnitCost || 0,
          accountCode: line.accountCode,
        })),
      });
      const previousKey = intentKey({
        mode,
        purpose: asStr(header.purpose),
        qtyEntry: asStr(header.qty_entry),
        date: isoDate(header.adjust_date),
        account: asStr(header.account_code),
        customerId: asStr(header.customer_id),
        jobId: asStr(header.job_id),
        lines: storedLines.map((line) => ({
          itemId: asStr(line.item_id),
          enteredUnit: asStr(line.entered_unit),
          factor: asNum(line.factor),
          enteredQty: asNum(line.entered_qty),
          target: mode === "QUANTITY" ? null : asNum(line.after_value),
          receiveUnitCost: asNum(line.unit_cost_entered),
          accountCode: asStr(line.account_code),
        })),
      });
      if (draftKey === previousKey) {
        await sql.query(
          `update inventory_adjustments set memo = $1, tax_decision = $2, tax_note = $3, tax_ref = $4, updated_at = now() where id = $5`,
          [draft.memo.trim(), String(draft.taxDecision || ""), String(draft.taxNote || ""), String(draft.taxRef || ""), id],
        );
        return { id, reference, created: false, warnings: ["No stock or journal change."] };
      }
      const draftStock = stockSignature({
        mode: draft.mode,
        purpose: draft.purpose,
        qtyEntry: draft.qtyEntry,
        date: draft.date,
        customerId: String(draft.customerId || ""),
        jobId: String(draft.jobId || ""),
        lines: input.lines.map((line) => ({
          itemId: line.itemId,
          enteredUnit: line.enteredUnit,
          factor: line.factor,
          enteredQty: line.enteredQty,
          target: draft.mode === "QUANTITY" ? null : line.targetValue,
          receiveUnitCost: line.receiveUnitCost || 0,
        })),
      });
      const previousStock = stockSignature({
        mode,
        purpose: asStr(header.purpose),
        qtyEntry: asStr(header.qty_entry),
        date: isoDate(header.adjust_date),
        customerId: asStr(header.customer_id),
        jobId: asStr(header.job_id),
        lines: storedLines.map((line) => ({
          itemId: asStr(line.item_id),
          enteredUnit: asStr(line.entered_unit),
          factor: asNum(line.factor),
          enteredQty: asNum(line.entered_qty),
          target: mode === "QUANTITY" ? null : asNum(line.after_value),
          receiveUnitCost: asNum(line.unit_cost_entered),
        })),
      });
      if (draftStock === previousStock) {
        const headerAccount = draft.accountCode.trim();
        const live = await sql.query<{ id: string }>(
          `select id from vouchers
           where source_type = $1 and source_id = $2
             and coalesce(reversal_of, '') = ''
             and coalesce(reversed_by, '') = ''`,
          [ADJUST_SOURCE, id],
        );
        if (live.length !== 1) {
          throw new Error(live.length === 0
            ? "This adjustment has no active journal to reclassify. Nothing was posted."
            : "This adjustment has more than one active journal. Nothing was posted.");
        }
        const journalLines: Array<{ accountCode: string; valueChange: number; jobId: string; code: string; name: string }> = [];
        for (const line of storedLines) {
          const itemId = asStr(line.item_id);
          const requested = draft.allowMixedAccounts
            ? String(draft.lines.find((row) => row.itemId === itemId)?.accountCode || headerAccount).trim()
            : headerAccount;
          const names = await sql.query<{ code: string; name: string }>(
            "select coalesce(code, '') as code, name from items where id = $1",
            [itemId],
          );
          journalLines.push({
            accountCode: requested,
            valueChange: money(asNum(line.qty_cost) + asNum(line.value_residual)),
            jobId: asStr(line.job_id),
            code: asStr(names[0]?.code),
            name: asStr(names[0]?.name),
          });
          await sql.query("update inventory_adjustment_lines set account_code = $1 where id = $2", [requested, asStr(line.id)]);
        }
        await resolveAccount(sql, INVENTORY_CODE);
        for (const line of journalLines) await resolveAccount(sql, line.accountCode);
        await reverseJournalBySource(sql, ADJUST_SOURCE, id);
        const voucherId = await journalFor(sql, draft, id, reference, journalLines, actor);
        if (!voucherId && journalLines.some((line) => Math.abs(line.valueChange) >= moneyHalfUnit())) {
          throw new Error("The journal could not be rebuilt for the new account. Nothing was posted.");
        }
        await sql.query(
          `update inventory_adjustments set account_code = $1, voucher_id = $2, memo = $3, tax_decision = $4, tax_note = $5, tax_ref = $6, updated_at = now() where id = $7`,
          [headerAccount, voucherId, draft.memo.trim(), String(draft.taxDecision || ""), String(draft.taxNote || ""), String(draft.taxRef || ""), id],
        );
        await writeAudit(sql, staff, {
          action: "RECLASS_ADJUSTMENT",
          entityType: "InventoryAdjustment",
          entityId: id,
          entityNo: reference,
          amount: money(journalLines.reduce((sum, line) => sum + line.valueChange, 0)),
          notes: `Account ${asStr(header.account_code)} to ${headerAccount}. Stock was not changed.`,
        });
        return { id, reference, created: false, warnings: ["Account updated. Stock quantity and cost were not changed."] };
      }
      for (const line of draft.lines) {
        const later = await laterMovement(sql, line.itemId, isoDate(header.adjust_date), id, header.created_at);
        if (later) throw new Error(`A later movement (${later}) depends on this adjustment. Reverse that first. Nothing was changed.`);
      }
      await undoEffects(sql, id, reference);
      const again = await loadFacts(sql, draft, id, "9999-12-31", saved, true);
      const rebuilt = planAdjustment(again.input);
      if (!rebuilt.ok) throw new Error(rebuilt.error);
      await resolveAccount(sql, INVENTORY_CODE);
      for (const line of rebuilt.lines) await resolveAccount(sql, line.accountCode);
      const method = await stockValuationMethod(sql);
      const actual = await applyPlan(sql, draft, id, reference, rebuilt.lines, method);
      const voucherId = await journalFor(sql, draft, id, reference, actual, actor);
      await insertLines(sql, id, actual, memos);
      await sql.query(
        `update inventory_adjustments set adjust_date = $1, mode = $2, purpose = $3, qty_entry = $4, account_code = $5,
         customer_id = $6, job_id = $7, memo = $8, tax_decision = $9, tax_note = $10, tax_ref = $11, voucher_id = $12, updated_at = now()
         where id = $13`,
        [draft.date, draft.mode, draft.purpose, draft.qtyEntry, draft.accountCode, String(draft.customerId || ""), String(draft.jobId || ""), draft.memo.trim(), String(draft.taxDecision || ""), String(draft.taxNote || ""), String(draft.taxRef || ""), voucherId, id],
      );
      await writeAudit(sql, staff, { action: "UPDATE_ADJUSTMENT", entityType: "InventoryAdjustment", entityId: id, entityNo: reference, amount: money(actual.reduce((sum, line) => sum + line.valueChange, 0)), notes: draft.memo.trim() });
      return { id, reference, created: false, warnings: rebuilt.warnings };
    }

    id = nid();
    reference = await allocateRef(sql);
    const { input, memos } = await loadFacts(sql, draft, id, "9999-12-31", new Map(), true);
    const plan = planAdjustment(input);
    if (!plan.ok) throw new Error(plan.error);
    await resolveAccount(sql, INVENTORY_CODE);
    for (const line of plan.lines) await resolveAccount(sql, line.accountCode);
    try {
      await sql.query("savepoint adj_header");
      const seqRows = await sql.query<{ n: number }>("select coalesce(max(alloc_seq), 0) + 1 as n from inventory_adjustments");
      const allocSeq = Math.max(1, asNum(seqRows[0]?.n) || 1);
      await sql.query(
        `insert into inventory_adjustments (
           id, reference_no, adjust_date, mode, purpose, qty_entry, account_code, customer_id, job_id, memo,
           tax_decision, tax_note, tax_ref, status, client_request_id, voucher_id, created_by, alloc_seq
         ) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'POSTED',$14,'',$15,$16)`,
        [id, reference, draft.date, draft.mode, draft.purpose, draft.qtyEntry, draft.accountCode, String(draft.customerId || ""), String(draft.jobId || ""), draft.memo.trim(), String(draft.taxDecision || ""), String(draft.taxNote || ""), String(draft.taxRef || ""), requestId, actor || null, allocSeq],
      );
      await sql.query("release savepoint adj_header");
    } catch (err) {
      try { await sql.query("rollback to savepoint adj_header"); } catch { /* ignore */ }
      if (requestId && isUniqueViolation(err)) {
        const existing = await sql.query<{ id: string; reference_no: string }>(
          "select id, reference_no from inventory_adjustments where client_request_id = $1",
          [requestId],
        );
        if (existing[0]) return { id: asStr(existing[0].id), reference: asStr(existing[0].reference_no), created: false, warnings: [] as string[] };
      }
      throw err;
    }
    const method = await stockValuationMethod(sql);
    const actual = await applyPlan(sql, draft, id, reference, plan.lines, method);
    const voucherId = await journalFor(sql, draft, id, reference, actual, actor);
    if (voucherId) await sql.query("update inventory_adjustments set voucher_id = $1 where id = $2", [voucherId, id]);
    await insertLines(sql, id, actual, memos);
    await writeAudit(sql, staff, { action: "CREATE_ADJUSTMENT", entityType: "InventoryAdjustment", entityId: id, entityNo: reference, amount: money(actual.reduce((sum, line) => sum + line.valueChange, 0)), notes: draft.memo.trim() });
    return { id, reference, created: true, warnings: plan.warnings };
  });
}

// Fix 443: `checked` = the user the server action already proved with requireHiSec (also the SuperAdmin, who has no
// staff_users row; before, the delete then always said "This account is disabled").
export async function deleteInventoryAdjustment(sql: Sql, userId: string, id: string, pin: string, checked?: Staff) {
  if (!checked) await checkDeleteRight(sql, userId, pin);
  return removeAdjustment(sql, userId, id, checked);
}

async function checkDeleteRight(sql: Sql, userId: string, pin: string) {
  const staffRows = await sql.query<{ role: string; permissions: string; is_active: boolean; name: string; id: string }>(
    "select id, name, role, permissions, is_active from staff_users where user_id = $1 limit 1",
    [userId],
  );
  const who = staffRows[0];
  if (!who || who.is_active === false) throw new Error("This account is disabled");
  if (!hasPerm(who.permissions, "hiSec", "delete", who.role)) {
    throw new Error("You do not have Delete Access (Hi-Sec). Tick it in Users & roles, then try again.");
  }
  if (isLanSql(sql)) {
    const checked = await verifyLanHiSec(pin);
    if (!checked.ok) throw new Error(checked.error || "Wrong Hi-Sec PIN");
  } else {
    const pins = await sql.query<{ hi_sec_pin: string }>("select hi_sec_pin from settings where id = 'company'");
    const stored = asStr(pins[0]?.hi_sec_pin);
    if (!stored) throw new Error("Set a Hi-Sec PIN in Users & access first");
    if (!(await verifyPassword(String(pin || ""), stored))) throw new Error("Wrong Hi-Sec PIN");
  }
}

async function removeAdjustment(sql: Sql, userId: string, id: string, checked?: Staff) {
  return withTx(sql, async () => {
    await ensureAdjustTables(sql);
    await sql.query("select id from settings where id = 'company' for update");
    const rows = await sql.query<Record<string, unknown>>("select * from inventory_adjustments where id = $1 for update", [id]);
    const header = rows[0];
    if (!header || asStr(header.status) !== "POSTED") throw new Error("That adjustment is already deleted. Nothing was changed.");
    const latest = await sql.query<{ id: string }>(
      `select id from inventory_adjustments
       where status = 'POSTED'
       order by alloc_seq desc nulls last, created_at desc, id desc
       limit 1`,
    );
    if (asStr(latest[0]?.id) !== id) throw new Error("Only the latest adjustment can be deleted.");
    const lines = await sql.query<{ item_id: string }>("select item_id from inventory_adjustment_lines where adjustment_id = $1", [id]);
    for (const line of lines) {
      const later = await laterMovement(sql, asStr(line.item_id), isoDate(header.adjust_date), id, header.created_at);
      if (later) throw new Error(`A later movement (${later}) depends on this adjustment. Reverse that first. Nothing was changed.`);
    }
    await undoEffects(sql, id, asStr(header.reference_no));
    await sql.query("update inventory_adjustments set status = 'DELETED', updated_at = now() where id = $1", [id]);
    await sql.query("update settings set adj_reclaim = $1 where id = 'company'", [asStr(header.reference_no)]);
    const staff = checked ? [] : await sql.query<Record<string, unknown>>("select * from staff_users where user_id = $1 limit 1", [userId]);
    const actor = checked ? checked : staff[0]
      ? { id: asStr(staff[0].id), user_id: userId, username: null, name: asStr(staff[0].name), email: null, role: asStr(staff[0].role), permissions: "{}", is_active: true }
      : null;
    await writeAudit(sql, actor, { action: "DELETE_ADJUSTMENT", entityType: "InventoryAdjustment", entityId: id, entityNo: asStr(header.reference_no), notes: "Deleted with Hi-Sec. Stock and journal effects removed." });
    return { id, reference: asStr(header.reference_no) };
  });
}

export async function adjustmentReport(sql: Sql, kind: string, from: string, to: string, itemId: string) {
  await ensureAdjustTables(sql);
  const purposes: Record<string, string[]> = {
    "adj-consume": ["RO_WIP", "JOB_COST", "COMPANY_USE"],
    "adj-free": ["FREE_SUPPLY", "WARRANTY"],
    "adj-value": ["WRITE_DOWN", "VALUE_CORRECTION"],
  };
  const rows = await sql.query<Record<string, unknown>>(
    `select h.reference_no, h.adjust_date::text as adjust_date, h.purpose, h.mode, h.account_code, h.customer_id, h.job_id, h.status, h.memo,
            l.item_id, l.entered_unit, l.entered_qty, l.base_delta, l.qty_cost, l.value_residual, l.before_qty, l.after_qty, l.before_value, l.after_value,
            coalesce(i.code, '') as code, coalesce(i.name, '') as name
     from inventory_adjustments h
     join inventory_adjustment_lines l on l.adjustment_id = h.id
     left join items i on i.id = l.item_id
     where h.adjust_date >= $1 and h.adjust_date <= $2 and h.status = 'POSTED'
     order by h.adjust_date, h.reference_no, l.line_no`,
    [from, to],
  );
  const wanted = purposes[kind];
  const filtered = rows.filter((row) => {
    if (itemId && asStr(row.item_id) !== itemId && asStr(row.code) !== itemId) return false;
    if (wanted && !wanted.includes(asStr(row.purpose))) return false;
    return true;
  });
  const headers = ["Reference", "Date", "Purpose", "Item", "Unit", "Entered", "Base change", "Quantity value", "Value residual", "Account", "Status"];
  const body = filtered.map((row) => [
    asStr(row.reference_no),
    asStr(row.adjust_date).slice(0, 10),
    asStr(row.purpose),
    `${asStr(row.code)} ${asStr(row.name)}`.trim(),
    asStr(row.entered_unit),
    String(asNum(row.entered_qty)),
    String(asNum(row.base_delta)),
    money(row.qty_cost).toFixed(2),
    money(row.value_residual).toFixed(2),
    asStr(row.account_code),
    asStr(row.status),
  ]);
  const net = money(filtered.reduce((sum, row) => sum + asNum(row.qty_cost) + asNum(row.value_residual), 0));
  return {
    headers,
    rows: body,
    note: "Quantity value and the value residual are shown separately. Quantities are not added across different items. This report does not post.",
    amount: net,
    count: body.length,
  };
}

export async function adjustmentAccountMismatches(sql: Sql) {
  await ensureAdjustTables(sql);
  const rows = await sql.query<Record<string, unknown>>(
    `select h.id, h.reference_no, h.adjust_date::text as adjust_date, h.account_code as header_account,
            l.account_code as line_account, l.qty_cost, l.value_residual
     from inventory_adjustments h
     join inventory_adjustment_lines l on l.adjustment_id = h.id
     where h.status = 'POSTED'
     order by h.alloc_seq, l.line_no`,
  );
  const out: Array<{ id: string; reference: string; date: string; headerAccount: string; lineAccount: string; value: number; journalAccount: string }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = asStr(row.id);
    const headerAccount = asStr(row.header_account);
    const lineAccount = asStr(row.line_account);
    let journalAccount = "";
    if (!seen.has(id)) {
      seen.add(id);
      const journal = await sql.query<{ account_code: string }>(
        `select l.account_code
         from voucher_lines l
         join vouchers v on v.id = l.voucher_id
         where v.source_type = $1 and v.source_id = $2
           and coalesce(v.reversal_of, '') = '' and coalesce(v.reversed_by, '') = ''
           and l.account_code <> $3 and l.debit > ${moneyHalfUnit()}`,
        [ADJUST_SOURCE, id, INVENTORY_CODE],
      );
      journalAccount = asStr(journal[0]?.account_code);
    }
    if (lineAccount !== headerAccount || (journalAccount && journalAccount !== headerAccount)) {
      out.push({
        id,
        reference: asStr(row.reference_no),
        date: asStr(row.adjust_date).slice(0, 10),
        headerAccount,
        lineAccount,
        value: money(asNum(row.qty_cost) + asNum(row.value_residual)),
        journalAccount,
      });
    }
  }
  return out;
}
