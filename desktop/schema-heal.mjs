// Fix 449: books that cannot be "prepared" for this program version (the schema step after the books open).
// 1. healSchema removes old indexes that a later migration replaced. Fix 448 showed one of them coming back
//    (the adjustment-number index refused to build when a deleted adjustment number was used again).
//    It runs every time books open, before the migrations and the feature tables, on PGlite and PostgreSQL.
// 2. A prepare failure is remembered per company (books/prepare-problems.json), so Switch company >
//    "Check books of all companies" shows it with a Repair link, even after the program went back to another company.
import fs from "node:fs";
import path from "node:path";

/** Indexes replaced by a later migration (0018: number indexes, 0056: adjustment number). Never created again. */
export const OBSOLETE_INDEXES = ["inventory_adjustments_ref_uidx", "receipts_receipt_no_uidx", "vendor_payments_no_uidx"];

export function healStatements() {
  return OBSOLETE_INDEXES.map((name) => `drop index if exists ${name}`);
}

/** query(text) runs one statement. A statement that fails is skipped: healing never stops the books from opening. */
export async function healSchema(query) {
  const done = [];
  for (const text of healStatements()) {
    try {
      await query(text);
      done.push(text);
    } catch {
      /* the next open tries again */
    }
  }
  return done;
}

// Fix 750: planner statistics of PGlite books. PGlite has no autovacuum, so a table never analysed shows the planner "1 row" and it
// picks nested loops (measured on 3,000 invoices: account ledger 2.5 s, P&L stock workings 4.4 s; after ANALYZE 0.16 s / 0.65 s).
// PGlite does not count changed rows, so staleness is read from the table size: never analysed (reltuples -1), or now more than twice
// the pages recorded at the last analyse. Small tables (under 64 pages = 512 KB) never matter.
export const STATS_MIN_PAGES = 64;
export const STATS_STALE_SQL = `select c.relname as name
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind = 'r'
   and pg_relation_size(c.oid) / 8192 >= ${STATS_MIN_PAGES}
   and (c.reltuples < 0 or pg_relation_size(c.oid) / 8192 > 2 * c.relpages + 32)
 order by pg_relation_size(c.oid) desc`;

/** query(text) returns rows. Names of the tables whose statistics are missing or old. */
export async function staleStatisticsTables(query) {
  const rows = await query(STATS_STALE_SQL);
  return (rows || []).map((r) => String(r.name)).filter((name) => /^[a-z0-9_]+$/i.test(name));
}

/** Analyses the stale tables only (about 1 s for a 200 MB company). Never throws; returns what was analysed. */
export async function refreshStatistics(query, { max = 40 } = {}) {
  const done = [];
  let names;
  try { names = await staleStatisticsTables(query); } catch { return done; }
  for (const name of names.slice(0, max)) {
    try {
      await query(`analyze "${name}"`);
      done.push(name);
    } catch {
      /* the next check tries again */
    }
  }
  return done;
}

function file(root) {
  return path.join(root, "books", "prepare-problems.json");
}

export function readPrepareProblems(root) {
  try {
    const data = JSON.parse(fs.readFileSync(file(root), "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function write(root, data) {
  try {
    fs.mkdirSync(path.dirname(file(root)), { recursive: true });
    const tmp = `${file(root)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file(root));
  } catch {
    /* a note only */
  }
}

export function notePrepareProblem(root, companyId, err, now = new Date()) {
  if (!root || !companyId) return;
  const data = readPrepareProblems(root);
  data[companyId] = { error: String(err && err.message ? err.message : err).slice(0, 300), at: now.toISOString() };
  write(root, data);
}

export function clearPrepareProblem(root, companyId) {
  if (!root) return;
  const data = readPrepareProblems(root);
  if (!companyId || !(companyId in data)) return;
  delete data[companyId];
  write(root, data);
}

/** Check books rows: a company that opens but could not be prepared is shown as "prepare" with the reason. */
export function withPrepareProblems(rows, problems) {
  return rows.map((row) => {
    const p = problems[row.id];
    if (!p || row.state === "open") return row;
    if (row.state === "ok" || row.state === "lock") return { ...row, state: "prepare", error: p.error, at: p.at };
    return row;
  });
}
