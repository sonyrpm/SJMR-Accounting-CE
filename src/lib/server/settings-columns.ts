/**
 * Fix 471: a settings column that an older install may still lack is added once per open books (onceSchema), not on every
 * settings save. `alter table ... add column if not exists` takes an exclusive lock on settings even when the column is
 * already there (PostgreSQL), so running it at each save locked the table for every reader of the company settings.
 * The migrations (0057 to 0123) add all of these columns; this keeps the guarantee for books that skipped one.
 */
import { onceSchema } from "@/lib/schema-ready";
import type { Sql } from "@/lib/db";

const COLUMN = /^alter table settings add column if not exists ([a-z_][a-z0-9_]*)\s/i;

/** Runs `ddl` (an "alter table settings add column if not exists <name> ..." statement) once per open books. */
export async function ensureSettingsColumn(sql: Sql, ddl: string, opts: { soft?: boolean } = {}): Promise<void> {
  const m = COLUMN.exec(ddl);
  if (!m) throw new Error("ensureSettingsColumn: not a settings column statement");
  await onceSchema(sql, `settings-column:${m[1].toLowerCase()}`, async () => {
    if (opts.soft) await sql.query(ddl).catch(() => undefined);
    else await sql.query(ddl);
  });
}
