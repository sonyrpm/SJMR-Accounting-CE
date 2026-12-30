/** Shared rules for the measured performance fixes. No database and no screen. */
import { scanName } from "@/lib/bill-scan";

export const PICKER_LIMIT = 50;
export const PICKER_BOUGHT_CAP = 80;
export const SCAN_CANDIDATE_CAP = 400;
export const BACKUP_IDLE_MS = 15_000;
export const BACKUP_MAX_DEFER_MS = 5 * 60 * 1000;
export const ANALYZE_MIN_ROWS = 1000;

/** A timed backup waits while this window or any other PC is saving, and never waits more than five minutes. */
export function backupMayRun(input: {
  now: number;
  lastInputAt: number;
  deferredSince: number | null;
  lastHostWriteAt?: number;
  hostBusy?: boolean;
}): { run: boolean; deferredSince: number | null } {
  const hostWrite = Number(input.lastHostWriteAt) || 0;
  const localActive = input.lastInputAt > 0 && input.now - input.lastInputAt < BACKUP_IDLE_MS;
  const hostActive = input.hostBusy === true || (hostWrite > 0 && hostWrite <= input.now && input.now - hostWrite < BACKUP_IDLE_MS);
  if (!localActive && !hostActive) return { run: true, deferredSince: null };
  const since = input.deferredSince ?? input.now;
  if (input.now - since >= BACKUP_MAX_DEFER_MS) return { run: true, deferredSince: null };
  return { run: false, deferredSince: since };
}

export type StockRead = "none" | "all" | "item";

/** Which stock tables a report needs. A low-stock or one-item ledger must not read every movement. */
export function stockReportReads(kind: string, method: string, itemId: string): { moves: StockRead; values: boolean; purchases: boolean } {
  if (kind === "low" || kind === "reconcile" || kind === "layers") return { moves: "none", values: false, purchases: false };
  if (kind === "age" && method === "FIFO") return { moves: "none", values: false, purchases: false };
  if (kind === "party") return { moves: "none", values: false, purchases: false };
  // Fix 751: these never print a purchase bill label, and age under moving average uses only the last receipt
  if (kind === "age" || kind === "summary" || kind === "valuation") return { moves: "all", values: kind !== "age", purchases: false };
  if (kind === "ledger") return itemId ? { moves: "item", values: true, purchases: true } : { moves: "none", values: false, purchases: false };
  if (kind === "detail") return { moves: "all", values: false, purchases: false };
  if (kind === "profit") return { moves: "all", values: false, purchases: false };
  return { moves: "all", values: true, purchases: true };
}

export function mergeById<T extends { id: string }>(current: readonly T[], extra: readonly T[]): T[] {
  const map = new Map(current.map((row) => [row.id, row]));
  for (const row of extra) map.set(row.id, row);
  return [...map.values()];
}

/** Line items plus the latest bought items. The box does not ask for the whole catalog. */
export function pickerLoadIds(lineIds: readonly string[], boughtIds: readonly string[]): string[] {
  const lines = lineIds.map((id) => String(id || "").trim()).filter(Boolean);
  const bought = boughtIds.map((id) => String(id || "").trim()).filter(Boolean).slice(0, PICKER_BOUGHT_CAP);
  return [...new Set([...lines, ...bought])];
}

export function normTyped(value: string): string {
  return String(value ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** $1 is the typed text with % wildcards, $2 is the same text without them. Exact code and name come first. */
export function pickerMatchSql(alias = "i"): string {
  return `(${alias}.name ilike $1 or coalesce(${alias}.code,'') ilike $1 or coalesce(${alias}.sales_description,'') ilike $1 or coalesce(${alias}.purchase_description,'') ilike $1)`;
}

export function pickerRankSql(alias = "i"): string {
  return `case when lower(coalesce(${alias}.code,'')) = lower($2) then 0 when lower(${alias}.name) = lower($2) then 1 when lower(coalesce(${alias}.sales_description,'')) = lower($2) then 2 when lower(coalesce(${alias}.purchase_description,'')) = lower($2) then 3 else 4 end`;
}

/** Same idea as the typed-line warning: exact name or code, or a name contained in the typed text. */
export function typedStockWhere(alias = "i"): string {
  return `coalesce(${alias}.is_service, false) = false
    and coalesce(${alias}.item_kind, 'INVENTORY') not in ('SERVICE', 'EXPENSE')
    and (
      lower(${alias}.name) = any($1::text[])
      or lower(coalesce(${alias}.code, '')) = any($1::text[])
      or exists (select 1 from unnest($2::text[]) as d(txt) where char_length(d.txt) >= 4 and position(d.txt in lower(${alias}.name)) > 0)
      or exists (select 1 from unnest($1::text[]) as d(txt) where char_length(${alias}.name) >= 4 and position(lower(${alias}.name) in d.txt) > 0)
    )`;
}

/** Bill-scan candidates. $1 is the bill line; later params are %token% patterns. */
export function scanSearchSql(billText: string, tokens: readonly string[]): { where: string; params: unknown[]; order: string } {
  const params: unknown[] = [billText];
  const parts = [
    "lower(i.name) = lower($1)",
    "lower(coalesce(i.code,'')) = lower($1)",
    "lower(coalesce(i.purchase_description,'')) = lower($1)",
    "lower(coalesce(i.sales_description,'')) = lower($1)",
  ];
  const scores = ["(case when lower(i.name) = lower($1) or lower(coalesce(i.code,'')) = lower($1) then 50 else 0 end)"];
  for (const token of tokens) {
    params.push(`%${token}%`);
    const n = params.length;
    const hit = `(i.name ilike $${n} or coalesce(i.code,'') ilike $${n} or coalesce(i.purchase_description,'') ilike $${n} or coalesce(i.sales_description,'') ilike $${n})`;
    parts.push(hit);
    scores.push(`(case when ${hit} then 1 else 0 end)`);
  }
  return { where: `(${parts.join(" or ")})`, params, order: `(${scores.join(" + ")}) desc, i.name` };
}

/**
 * A scan that matches too many items keeps only exact name, code or description hits.
 * A cut-off list must not look like the only match.
 */
export function capScanRows<T extends { name?: unknown; code?: unknown; purchase_description?: unknown; sales_description?: unknown }>(
  rows: readonly T[],
  billText: string,
  cap = SCAN_CANDIDATE_CAP,
): T[] {
  if (rows.length <= cap) return [...rows];
  const key = scanName(billText);
  if (!key) return [];
  return rows.filter((row) => [row.name, row.code, row.purchase_description, row.sales_description].some((value) => scanName(String(value || "")) === key));
}
