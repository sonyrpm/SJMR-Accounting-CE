/**
 * Tables whose primary key is the single column id. Their rows already have a unique order, so a read that wants a
 * stable order (backup, Auditor snapshot) can sort by id alone instead of building and sorting the whole row text.
 * Any failure gives an empty set, which keeps the full, slower tie-break for every table.
 */
type Query = { query: <T>(text: string, params?: unknown[]) => Promise<T[]> };

export async function idKeyedTables(sql: Query): Promise<Set<string>> {
  try {
    const rows = await sql.query<{ table_name: string }>(
      `select tc.table_name from information_schema.table_constraints tc
         join information_schema.key_column_usage k on k.constraint_name = tc.constraint_name and k.table_schema = tc.table_schema and k.table_name = tc.table_name
        where tc.table_schema = 'public' and tc.constraint_type = 'PRIMARY KEY'
        group by tc.table_name having count(*) = 1 and min(k.column_name) = 'id'`,
    );
    return new Set(rows.map((r) => String(r.table_name)));
  } catch {
    return new Set();
  }
}

/** Order clause for a row alias: id alone when id is the primary key, else id then the full row text. */
export function stableRowOrder(alias: string, table: string, keyed: Set<string>): string {
  return keyed.has(table) ? `to_jsonb(${alias})->>'id'` : `to_jsonb(${alias})->>'id', to_jsonb(${alias})::text collate "C"`;
}
