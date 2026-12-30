import type { Sql } from "@/lib/db";

/**
 * A VAT / GST return that was filed (a non-voided tax return settlement) fixes the figures of its period. Saving a sales or purchase
 * document into that period changes the period's totals after the return was filed, so it needs a visible warning and the Hi-Sec PIN.
 */
export const FILED_PERIOD_PREFIX = "FILED_PERIOD: ";

export type FiledPeriod = { from: string; to: string; reference: string };

const day = (v: unknown) => String(v ?? "").slice(0, 10);

/** The filed return whose period holds the date, or null. Books without the table have none. */
export async function filedPeriodOf(sql: Sql, date: unknown): Promise<FiledPeriod | null> {
  const d = day(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const table = await sql.query<{ t: string | null }>("select to_regclass('tax_return_settlements')::text as t");
  if (!table[0]?.t) return null;
  const cols = await sql.query<{ n: number }>("select count(*)::int as n from information_schema.columns where table_name = 'tax_return_settlements' and column_name = 'voided_at'");
  const live = Number(cols[0]?.n || 0) > 0 ? "and voided_at is null" : "";
  const rows = await sql.query<{ from_date: unknown; to_date: unknown; reference: string }>(
    `select from_date, to_date, reference from tax_return_settlements where $1::date between from_date and to_date ${live} order by to_date desc limit 1`,
    [d],
  );
  return rows[0] ? { from: day(rows[0].from_date), to: day(rows[0].to_date), reference: String(rows[0].reference || "") } : null;
}

export function filedPeriodMessage(p: FiledPeriod, what: string): string {
  return `${FILED_PERIOD_PREFIX}The tax return for ${p.from} to ${p.to}${p.reference ? ` (reference ${p.reference})` : ""} was already filed. Saving this ${what} into that period changes its figures, and they will no longer match the filed return. Continue only if the return will be corrected. Enter the Hi-Sec PIN to continue.`;
}

/** The text after the marker when an error is the filed-period warning, else null. */
export function filedPeriodWarning(err: unknown): string | null {
  const text = err instanceof Error ? err.message : String(err ?? "");
  return text.startsWith(FILED_PERIOD_PREFIX) ? text.slice(FILED_PERIOD_PREFIX.length) : null;
}

/**
 * Returns the filed period when the document needs the warning (any of the dates is inside one). With no PIN the caller throws
 * `filedPeriodMessage`; with a PIN it checks the PIN and goes on.
 */
export async function findFiledPeriod(sql: Sql, dates: unknown[], saved?: { table: string; column: string; id: unknown }): Promise<FiledPeriod | null> {
  const all = dates.map(day).filter(Boolean);
  if (saved?.id && /^[a-z_]+$/.test(saved.table) && /^[a-z_]+$/.test(saved.column)) {
    const was = await sql.query<{ d: string | null }>(`select ${saved.column}::text as d from ${saved.table} where id = $1`, [String(saved.id)]);
    if (was[0]?.d) all.push(day(was[0].d));
  }
  for (const d of new Set(all)) {
    const hit = await filedPeriodOf(sql, d);
    if (hit) return hit;
  }
  return null;
}
