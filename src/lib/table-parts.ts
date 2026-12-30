/**
 * Fix 925: whole tables in one statement (one database snapshot, no lock), given in parts of PART_ROWS rows instead of one large jsonb value.
 * The database engine of the standard books never gives memory back: one value with every table made it grow by about 400 MB for good.
 */
export const PART_ROWS = 2000;

export type TablePart = { table_name: string; part: number; data: Record<string, unknown>[] };

/** `from` is a select with the wanted columns; `order` names its rows as "r" and must give one fixed order. */
export function tablePartsSql(name: string, from: string, order: string): string {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`${name} is not a books table.`);
  return `select '${name}' as table_name, ((x.rn - 1) / ${PART_ROWS})::int as part, jsonb_agg(x.j order by x.rn) as data `
    + `from (select to_jsonb(r) as j, row_number() over (order by ${order}) as rn from (${from}) r) x group by 2`;
}

/** The parts back as whole tables, in order. A table without rows has no part: it is an empty list. A missing or repeated part throws. */
export function joinTableParts(rows: TablePart[], names: string[]): Record<string, Record<string, unknown>[]> {
  const tables: Record<string, Record<string, unknown>[]> = {};
  const next: Record<string, number> = {};
  for (const name of names) { tables[name] = []; next[name] = 0; }
  for (const row of [...rows].sort((a, b) => Number(a.part) - Number(b.part))) {
    const list = tables[row.table_name];
    if (!list || !Array.isArray(row.data) || Number(row.part) !== next[row.table_name]) throw new Error(`${row.table_name} could not be read completely.`);
    next[row.table_name] += 1;
    for (const item of row.data) list.push(item);
  }
  return tables;
}
