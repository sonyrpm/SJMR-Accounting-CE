// Fix 386: the difference between this company's rows and the rows of another PC's backup, table by table (pure, no database).
export type SyncRow = Record<string, unknown>;

const ISO = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;

/** A timestamp can be written "2026-09-29 04:12:00+00" or "2026-09-29T04:12:00.000Z" by two engines: both become the same number. */
function norm(value: unknown): unknown {
  if (typeof value === "string" && ISO.test(value)) {
    const fixed = value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
    const t = Date.parse(fixed);
    if (Number.isFinite(t)) return `ts:${t}`;
    return value;
  }
  if (Array.isArray(value)) return value.map(norm);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as object).sort()) out[key] = norm((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

/** The row as text, for the columns named (the source PC may know fewer columns than this PC: only its columns count). */
export function canonicalRow(row: SyncRow, columns?: string[]): string {
  const keys = (columns ?? Object.keys(row)).slice().sort();
  const out: Record<string, unknown> = {};
  for (const key of keys) out[key] = norm(row[key] === undefined ? null : row[key]);
  return JSON.stringify(out);
}

export type TablePlan = {
  table: string;
  mode: "keyed" | "replace" | "same";
  insert: SyncRow[];
  update: SyncRow[];
  remove: unknown[][];
  replaceRows: SyncRow[];
  unchanged: number;
};

const keyOf = (row: SyncRow, pk: string[]) => JSON.stringify(pk.map((c) => norm(row[c] === undefined ? null : row[c])));

/** @param pk primary key columns of the table ([] = the table has none) */
export function planTable(table: string, current: SyncRow[], incoming: SyncRow[], pk: string[]): TablePlan {
  const plan: TablePlan = { table, mode: "same", insert: [], update: [], remove: [], replaceRows: [], unchanged: 0 };
  const keyed = pk.length > 0 && incoming.every((row) => pk.every((c) => row[c] !== undefined && row[c] !== null));
  if (!keyed) {
    const want = new Map<string, number>();
    for (const row of incoming) { const k = canonicalRow(row); want.set(k, (want.get(k) || 0) + 1); }
    const columns = incoming[0] ? Object.keys(incoming[0]) : [];
    const have = new Map<string, number>();
    for (const row of current) { const k = canonicalRow(row, columns); have.set(k, (have.get(k) || 0) + 1); }
    const same = want.size === have.size && [...want].every(([k, n]) => have.get(k) === n);
    if (same) { plan.unchanged = incoming.length; return plan; }
    return { ...plan, mode: "replace", replaceRows: incoming };
  }
  const mine = new Map<string, SyncRow>();
  for (const row of current) mine.set(keyOf(row, pk), row);
  const seen = new Set<string>();
  for (const row of incoming) {
    const key = keyOf(row, pk);
    if (seen.has(key)) throw new Error(`The other PC's data has the same key twice in ${table}. Nothing was changed.`);
    seen.add(key);
    const have = mine.get(key);
    if (!have) plan.insert.push(row);
    else if (canonicalRow(have, Object.keys(row)) !== canonicalRow(row)) plan.update.push(row);
    else plan.unchanged += 1;
  }
  for (const [key, row] of mine) if (!seen.has(key)) plan.remove.push(pk.map((c) => row[c]));
  if (plan.insert.length || plan.update.length || plan.remove.length) plan.mode = "keyed";
  return plan;
}

/** Tables that still differ (empty = this PC now holds exactly what the other PC sent). */
export function differences(current: Record<string, SyncRow[]>, incoming: Record<string, SyncRow[]>, tables: string[], pks: Map<string, string[]>): string[] {
  const bad: string[] = [];
  for (const table of tables) {
    if (!Array.isArray(incoming[table])) continue;
    const plan = planTable(table, current[table] || [], incoming[table], pks.get(table) || []);
    if (plan.mode !== "same") bad.push(table);
  }
  return bad;
}
