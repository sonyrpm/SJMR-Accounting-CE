export type SortKind = "text" | "number" | "date" | "doc" | "status";
export type SortDir = "asc" | "desc";

export type SortCol = { sql: string; kind: SortKind };

const STATUS_ORDER = [
  "draft",
  "open",
  "planning",
  "active",
  "on hold",
  "issued",
  "pending",
  "sending",
  "partial",
  "partially_paid",
  "unpaid",
  "paid",
  "cleared",
  "converted",
  "sent",
  "closed",
  "cancelled",
  "bounced",
  "failed",
  "reversed",
];

export function statusRank(status: string): number {
  const key = String(status || "").trim().toLowerCase().replace(/\s+/g, " ");
  const at = STATUS_ORDER.indexOf(key);
  return at >= 0 ? at : STATUS_ORDER.length;
}

function isBlank(value: unknown, kind: SortKind): boolean {
  if (value == null) return true;
  if (kind === "number") return !Number.isFinite(Number(value));
  return String(value).trim() === "";
}

export function compareDocNo(a: string, b: string): number {
  const left = String(a || "");
  const right = String(b || "");
  const prefix = left.replace(/[0-9]+/g, "").toLowerCase().localeCompare(right.replace(/[0-9]+/g, "").toLowerCase());
  if (prefix) return prefix;
  const na = Number((left.match(/\d+/g) || []).join("")) || 0;
  const nb = Number((right.match(/\d+/g) || []).join("")) || 0;
  if (na !== nb) return na - nb;
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
}

/** Blanks stay last in either direction. Tie is left to the caller. */
export function compareList(a: unknown, b: unknown, kind: SortKind, dir: SortDir = "asc"): number {
  const blankA = isBlank(a, kind);
  const blankB = isBlank(b, kind);
  if (blankA || blankB) {
    if (blankA && blankB) return 0;
    return blankA ? 1 : -1;
  }
  let cmp: number;
  if (kind === "number") cmp = Number(a) - Number(b);
  else if (kind === "date") cmp = String(a).slice(0, 10).localeCompare(String(b).slice(0, 10));
  else if (kind === "doc") cmp = compareDocNo(String(a), String(b));
  else if (kind === "status") {
    cmp = statusRank(String(a)) - statusRank(String(b));
    if (!cmp) cmp = String(a).localeCompare(String(b), undefined, { sensitivity: "base" });
  } else cmp = String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
  return dir === "desc" ? -cmp : cmp;
}

export function sortRows<T extends { id: string }>(
  rows: T[],
  read: (row: T) => unknown,
  kind: SortKind,
  dir: SortDir,
): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => compareList(read(a.row), read(b.row), kind, dir) || a.row.id.localeCompare(b.row.id) || a.index - b.index)
    .map((item) => item.row);
}

function dirSql(dir: string): "asc" | "desc" {
  return dir === "asc" ? "asc" : "desc";
}

function statusSql(expr: string): string {
  const arms = STATUS_ORDER.map((name, index) => `when '${name}' then ${index}`).join(" ");
  return `case lower(btrim(coalesce(${expr}::text, ''))) ${arms} else ${STATUS_ORDER.length} end`;
}

function docParts(expr: string, direction: "asc" | "desc"): string {
  const text = `${expr}::text`;
  const prefix = `lower(regexp_replace(coalesce(${text}, ''), '[0-9]+', '', 'g'))`;
  const num = `coalesce(nullif(regexp_replace(coalesce(${text}, ''), '[^0-9]', '', 'g'), '')::numeric, 0)`;
  return `${prefix} ${direction} nulls last, ${num} ${direction} nulls last, ${expr} ${direction} nulls last`;
}

/**
 * Whitelisted ORDER BY. Unknown keys and directions never reach SQL.
 * Empty values sort last. The fallback (usually date) is the tie-breaker.
 */
export function sqlListOrder(
  sortBy: string,
  dir: string,
  columns: Record<string, SortCol>,
  fallbackSql: string,
): string {
  const spec = columns[String(sortBy || "")];
  if (!spec || !/^[a-zA-Z0-9_(). ]+$/.test(spec.sql)) return fallbackSql;
  const direction = dirSql(dir);
  const blank =
    spec.kind === "number" || spec.kind === "date"
      ? `case when ${spec.sql} is null then 1 else 0 end`
      : `case when coalesce(${spec.sql}::text, '') = '' then 1 else 0 end`;
  const value =
    spec.kind === "doc"
      ? docParts(spec.sql, direction)
      : spec.kind === "status"
        ? `${statusSql(spec.sql)} ${direction}`
        : spec.kind === "text"
          ? `lower(${spec.sql}::text) ${direction} nulls last`
          : `${spec.sql} ${direction} nulls last`;
  return `${blank} asc, ${value}, ${fallbackSql}`;
}
