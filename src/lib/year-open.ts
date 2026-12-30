import type { Sql } from "@/lib/db";

/**
 * Plain-words refusal for a date inside a closed financial year. The books' own lock refuses it anyway, but its error is hidden
 * by the line-insert fallbacks, so the person would only see "transaction aborted". Check first, before any write.
 */
export async function assertYearOpen(sql: Sql, date: unknown, what = "a transaction", saved?: { table: string; column: string; id: unknown }) {
  const day = String(date ?? "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return;
  // Check the table first: a failed statement would abort the surrounding transaction.
  const table = await sql.query<{ t: string | null }>("select to_regclass('year_end_periods')::text as t");
  if (!table[0]?.t) return; // books without year-end tables have no closed year
  // An edit that keeps the saved date is left to the existing rules (the books' own lock still guards it).
  if (saved?.id && /^[a-z_]+$/.test(saved.table) && /^[a-z_]+$/.test(saved.column)) {
    const was = await sql.query<{ d: string | null }>(`select ${saved.column}::text as d from ${saved.table} where id = $1`, [String(saved.id)]);
    if (was[0]?.d && String(was[0].d).slice(0, 10) === day) return;
  }
  const rows = await sql.query<{ start_date: unknown }>("select start_date from year_end_periods where status = 'CLOSED' and $1::date between start_date and end_date limit 1", [day]);
  if (rows[0]) throw new Error(`Financial year starting ${String(rows[0].start_date).slice(0, 10)} is closed. Reopen it in Year-End before changing ${what} dated ${day}.`);
}
