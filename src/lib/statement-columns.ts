/** Customer / vendor statement columns (Fix 141): which columns show and in what order, kept per PC. Used by the screen, print, PDF and Excel. */

export type StatementColumnId = "date" | "type" | "narration" | "no" | "debit" | "credit" | "balance";

export const STATEMENT_COLUMNS: ReadonlyArray<{ id: StatementColumnId; label: string; numeric: boolean }> = [
  { id: "date", label: "Date", numeric: false },
  { id: "type", label: "Type", numeric: false },
  { id: "narration", label: "Narration", numeric: false },
  { id: "no", label: "Document No.", numeric: false },
  { id: "debit", label: "Debit", numeric: true },
  { id: "credit", label: "Credit", numeric: true },
  { id: "balance", label: "Balance", numeric: true },
];

/** The standard statement: the Narration column is off. */
export const DEFAULT_STATEMENT_COLUMNS: StatementColumnId[] = ["date", "type", "no", "debit", "credit", "balance"];
export const STATEMENT_COLUMNS_KEY = "sjmr.stmt-cols";
export const STATEMENT_COLUMNS_EVENT = "sjmr-stmt-cols";

const IDS = new Set<string>(STATEMENT_COLUMNS.map((c) => c.id));

/** Known columns only, no repeats, at least one; an empty or damaged list gives the standard columns. */
export function normalizeStatementColumns(saved: unknown): StatementColumnId[] {
  const out: StatementColumnId[] = [];
  if (Array.isArray(saved)) for (const id of saved) if (typeof id === "string" && IDS.has(id) && !out.includes(id as StatementColumnId)) out.push(id as StatementColumnId);
  return out.length ? out : [...DEFAULT_STATEMENT_COLUMNS];
}

export function readStatementColumns(storage: Pick<Storage, "getItem"> | null | undefined): StatementColumnId[] {
  try {
    const raw = storage?.getItem(STATEMENT_COLUMNS_KEY);
    return raw ? normalizeStatementColumns(JSON.parse(raw)) : [...DEFAULT_STATEMENT_COLUMNS];
  } catch {
    return [...DEFAULT_STATEMENT_COLUMNS];
  }
}

export function writeStatementColumns(storage: Pick<Storage, "setItem" | "removeItem"> | null | undefined, columns: StatementColumnId[]) {
  try {
    const next = normalizeStatementColumns(columns);
    if (next.join() === DEFAULT_STATEMENT_COLUMNS.join()) storage?.removeItem(STATEMENT_COLUMNS_KEY);
    else storage?.setItem(STATEMENT_COLUMNS_KEY, JSON.stringify(next));
  } catch {
    /* blocked storage: the choice lasts until the window closes */
  }
}

/** Forgets this PC's own choice: the report's columns from Settings > Report design (else the standard ones) apply again. */
export function clearStatementColumns(storage: Pick<Storage, "removeItem"> | null | undefined) {
  try {
    storage?.removeItem(STATEMENT_COLUMNS_KEY);
  } catch {
    /* blocked storage */
  }
}

/** Show or hide one column; the last visible column cannot be hidden. A column that comes back goes to its place in the standard order. */
export function toggleStatementColumn(current: StatementColumnId[], id: StatementColumnId): StatementColumnId[] {
  if (current.includes(id)) return current.length > 1 ? current.filter((x) => x !== id) : current;
  const order = STATEMENT_COLUMNS.map((c) => c.id);
  const next = [...current, id];
  return next.sort((a, b) => order.indexOf(a) - order.indexOf(b));
}

/** Move one visible column left (-1) or right (+1). */
export function moveStatementColumn(current: StatementColumnId[], id: StatementColumnId, step: -1 | 1): StatementColumnId[] {
  const i = current.indexOf(id);
  const j = i + step;
  if (i < 0 || j < 0 || j >= current.length) return current;
  const next = [...current];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
}

export const statementColumnLabel = (id: StatementColumnId) => STATEMENT_COLUMNS.find((c) => c.id === id)!.label;
export const statementColumnNumeric = (id: StatementColumnId) => STATEMENT_COLUMNS.find((c) => c.id === id)!.numeric;
