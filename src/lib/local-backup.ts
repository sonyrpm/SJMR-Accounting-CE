import { roPictureCall, type ROPictureFiles } from "./ro-pictures.ts";
import { renameLegacyBackupTables } from "../../desktop/legacy-names.mjs";
import { encodeBooksBackup, decryptBooksJson } from "../../desktop/backup-codec.mjs";
import { assertYearEndBackup } from "../../desktop/year-end-validate.mjs";
import { ensureFeatureTables, FEATURE_TABLES } from "../../desktop/feature-schema.mjs";
import { getLocalSql, resetLocalSql } from "@/lib/local-db";
import { APP_ID, isKnownBackupApp } from "@/lib/legacy-ids";
import { BACKUP_TABLES, BACKUP_SKIP_TABLES, unclassifiedTables } from "@/lib/data-class";
import { resetSchemaReady } from "@/lib/schema-ready";
import { assertBackupCountry, backupHeaderFor, generalJurisdictionOf, type BackupHeader, type CountryRef } from "@/lib/tax/backup-country";
import { countryChoice } from "@/lib/tax/meta";
import { readCompanyProfile, profileFromSettings, writeCountryOnce } from "@/lib/tax/profile";
import { ANALYZE_MIN_ROWS } from "@/lib/perf-guard";
import { idKeyedTables, stableRowOrder } from "@/lib/id-keyed-tables";

export const TABLES = BACKUP_TABLES;

export const DELETE_ORDER = [...TABLES].reverse();

export async function existingPublicTables(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }): Promise<Set<string>> {
  try {
    const rows = await sql.query<{ table_name: string }>(
      `select table_name from information_schema.tables
       where table_schema = 'public' and table_type = 'BASE TABLE'`,
    );
    return new Set(rows.map((r) => String(r.table_name)));
  } catch {
    return new Set(TABLES);
  }
}

/** Delete only tables that exist. Never catch SQL errors inside an open transaction. */
export async function deleteTablesIfPresent(
  sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> },
  tables: string[],
) {
  const have = await existingPublicTables(sql);
  for (const table of tables) {
    if (!have.has(table)) continue;
    await sql.query(`delete from ${table}`);
  }
}
const HANDLE_DB = "sjmr-fs";
const HANDLE_KEY = "books-folder";

export type BooksFile = Partial<BackupHeader> & {
  /** Registry id of the company the backup was taken from (absent in older backups; the company name is compared then). */
  company_id?: string;
  ro_pictures?: ROPictureFiles;
  version: 1;
  table_manifest?: string[];
  app: string;
  exportedAt: string;
  tables: Record<string, Record<string, unknown>[]>;
};

type BooksSql = { query: <T>(text: string, params?: unknown[]) => Promise<T[]> };

/** Country and tax rules of the company whose books these are (empty = the default country). */
export async function openBooksCountry(sql: BooksSql): Promise<CountryRef> {
  const profile = await readCompanyProfile(sql as Parameters<typeof readCompanyProfile>[0]);
  // Fix 644: a General company also names its chosen country
  let jurisdiction = "";
  if (profile.regime === "GEN") {
    const rows = await (sql as Parameters<typeof readCompanyProfile>[0]).query<Record<string, unknown>>("select tax_regime, to_jsonb(s)->>'general_tax' as general_tax from settings s where id = 'company'").catch(() => []);
    jurisdiction = generalJurisdictionOf(rows[0]);
  }
  return { code: profile.countryCode, regime: profile.regime, ...(jurisdiction ? { jurisdiction } : {}) };
}

function openNamedHandleDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains("kv")) req.result.createObjectStore("kv");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function openHandleDb() {
  return openNamedHandleDb(HANDLE_DB);
}

async function putHandle(handle: FileSystemDirectoryHandle) {
  const db = await openHandleDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(handle, HANDLE_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getSavedFolderHandle(): Promise<FileSystemDirectoryHandle | null> {
  if (typeof indexedDB === "undefined") return null;
  for (const name of [HANDLE_DB]) {
    try {
      const db = await openNamedHandleDb(name);
      const found = await new Promise<FileSystemDirectoryHandle | null>((resolve, reject) => {
        const tx = db.transaction("kv", "readonly");
        const req = tx.objectStore("kv").get(HANDLE_KEY);
        req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) || null);
        req.onerror = () => reject(req.error);
      });
      if (found) return found;
    } catch {
      /* try next */
    }
  }
  return null;
}

export async function folderLabel(): Promise<string> {
  const h = await getSavedFolderHandle();
  return h?.name || "";
}

async function publicTables(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }) {
  let rows: { table_name: string }[];
  try {
    rows = await sql.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public'",
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    throw new Error(`Backup stopped. The table list could not be read. ${detail}`, { cause: err });
  }
  return new Set(rows.map((row) => String(row.table_name || "").toLowerCase()));
}

async function prepareFeatureTables(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }, action: "Backup" | "Restore") {
  try {
    await ensureFeatureTables(sql);
  } catch (err) {
    if (err instanceof Error && err.message.startsWith(`${action} stopped.`)) throw err;
    const detail = err instanceof Error ? err.message : "unknown error";
    const untouched = action === "Backup" ? "Nothing was saved as a complete backup." : "Nothing was changed.";
    throw new Error(`${action} stopped. The books schema could not be prepared. ${untouched} ${detail}`, { cause: err });
  }
}

/** Rows of one table read into one JSON value of the export (a jsonb value is limited to 255 MB). */
export const BACKUP_CHUNK_ROWS = 5000;

export async function exportBooksFrom(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }, opts?: { companyId?: string }): Promise<BooksFile> {
  const before = await publicTables(sql);
  for (const table of TABLES) {
    if (!before.has(table) && !(FEATURE_TABLES as readonly string[]).includes(table)) {
      throw new Error(`Backup stopped. Required table ${table} is missing. Nothing was saved as a complete backup.`);
    }
  }
  await prepareFeatureTables(sql, "Backup");
  const present = await publicTables(sql);
  const skip = new Set<string>(BACKUP_SKIP_TABLES);
  const unknown = unclassifiedTables([...present].filter((name) => !skip.has(name) && !TABLES.includes(name)));
  if (unknown.length) {
    throw new Error(`Backup stopped. ${unknown.join(", ")} is not in the backup plan. Nothing was saved as a complete backup.`);
  }
  // One SQL statement has one MVCC snapshot, without holding the shared writer's transaction lock between table reads.
  const exact = await sql.query<{ table_name: string; column_name: string; data_type: string }>(
    "select table_name, column_name, data_type from information_schema.columns where table_schema = 'public' and data_type in ('numeric', 'bigint')",
  );
  const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
  // A table whose primary key is the single column id sorts by id alone (same file, no full row text sorted for every row).
  const idKeyed = await idKeyedTables(sql);
  const reads = TABLES.map((table) => {
    if (!/^[a-z_]+$/.test(table)) throw new Error(`Backup stopped. ${table} is not a books table.`);
    if (!present.has(table)) throw new Error(`Backup stopped. Required table ${table} is missing. Nothing was saved as a complete backup.`);
    let row = "to_jsonb(t)";
    for (const col of exact.filter((col) => col.table_name === table)) {
      row += ` || jsonb_build_object('${col.column_name.replace(/'/g, "''")}', t.${quote(col.column_name)}::text)`;
    }
    // Each table is cut into parts of BACKUP_CHUNK_ROWS rows inside the same statement (same snapshot): one jsonb value cannot be larger than
    // 255 MB, so one value per table failed for a table of about 700,000 rows ("total size of jsonb array elements exceeds the maximum").
    return `select '${table}' as table_name, ((x.rn - 1) / ${BACKUP_CHUNK_ROWS})::int as part, jsonb_agg(x.j order by x.rn) as data from (select ${row} as j, row_number() over (order by ${stableRowOrder("t", table, idKeyed)}) as rn from ${table} t ) x group by 1, 2`;
  });
  let snapshot: { table_name: string; part: number; data: Record<string, unknown>[] }[];
  try { snapshot = await sql.query(reads.join(" union all ")); }
  catch (err) { throw new Error(`Backup stopped. The books tables could not be read. Nothing was saved as a complete backup. ${err instanceof Error ? err.message : "unknown error"}`, { cause: err }); }
  const tables: BooksFile["tables"] = {};
  for (const table of TABLES) tables[table] = [];
  for (const item of [...snapshot].sort((a, b) => Number(a.part) - Number(b.part))) {
    if (!Array.isArray(item.data) || !Array.isArray(tables[item.table_name])) throw new Error(`Backup stopped. ${item.table_name} could not be read completely.`);
    tables[item.table_name].push(...item.data);
  }
  for (const table of TABLES) if (!Array.isArray(tables[table])) throw new Error(`Backup stopped. Required table ${table} is missing from the snapshot.`);
  const profile = profileFromSettings(tables.settings.find((row) => row.id === "company"));
  // Pictures stay in the company Pictures folder; a backup keeps only the links (file names) that are already in the tables.
  return {
    version: 1,
    table_manifest: [...TABLES],
    app: APP_ID,
    exportedAt: new Date().toISOString(),
    ...backupHeaderFor({ code: profile.countryCode, regime: profile.regime, jurisdiction: generalJurisdictionOf(tables.settings.find((row) => row.id === "company")) }),
    ...(opts?.companyId ? { company_id: opts.companyId } : {}),
    tables,
  };
}

export async function openCompanyIdOrEmpty(): Promise<string> {
  try {
    const { booksStatus } = await import("@/lib/lan-sql");
    return String((await booksStatus())?.companyId || "");
  } catch {
    return "";
  }
}

export async function exportBooks(): Promise<BooksFile> {
  // The SQL is in the books-admin action: it runs on the main PC when that is switched on, in this window otherwise (Fix 118).
  const { booksExport } = await import("@/lib/server/books-admin");
  return booksExport({ data: { companyId: await openCompanyIdOrEmpty() } });
}

export function backupNameSlug(name: string): string {
  const slug = String(name || "Company").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug || "Company";
}

export function booksFileName(companyName?: string, when = new Date()) {
  if (!companyName) {
    const d = when.toISOString().slice(0, 10);
    return `sjmr-books-${d}.json`;
  }
  const stamp = when.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return `${backupNameSlug(companyName)}-backup-${stamp}.sjmr.bak`;
}

export async function downloadBooksFile() {
  const data = await exportBooks();
  const blob = new Blob([await encodeBooksBackup(data)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = booksFileName();
  a.click();
  URL.revokeObjectURL(url);
}

async function existingColumns(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }, table: string) {
  try {
    const rows = await sql.query<{ column_name: string }>(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = $1`,
      [table],
    );
    return new Set(rows.map((r) => String(r.column_name).toLowerCase()));
  } catch (err) {
    const detail = err instanceof Error ? err.message : "unknown error";
    throw new Error(`Restore stopped. Columns for ${table} could not be read. ${detail}`, { cause: err });
  }
}

/** Columns of type json / jsonb: a value in a backup row is a JSON value (string, number, array, object), not necessarily JSON text. */
async function jsonColumns(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }, table: string) {
  const rows = await sql.query<{ column_name: string }>(
    "select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 and data_type in ('json', 'jsonb')",
    [table],
  );
  return new Set(rows.map((r) => String(r.column_name).toLowerCase()));
}

const isJsonText = (value: string) => {
  try { JSON.parse(value); return true; } catch { return false; }
};

/**
 * The text sent for a json / jsonb column. A backup made by this program's snapshot export (it has a table manifest) holds the real JSON
 * value, so every value is written out as JSON: a plain string becomes a quoted JSON string. Before, the raw text went to the database and
 * the restore stopped with "invalid input syntax for type json" (a move to PostgreSQL, a test PC 2026-11-05), and an array reached the
 * PostgreSQL driver as a PostgreSQL array. An older file may hold the JSON as text already (made on the native engine): text that is valid
 * JSON is kept as it is, anything else is written as a JSON string.
 */
export function jsonColumnValue(value: unknown, exactValues: boolean): string | null {
  if (value === null || value === undefined) return null;
  if (!exactValues && typeof value === "string" && isJsonText(value)) return value;
  return JSON.stringify(value);
}

// These tables existed in the original books schema. Later feature tables may be absent only in legacy backups without a manifest.
const CORE_RESTORE_TABLES = ["staff_users", "settings", "customers", "items", "invoices", "invoice_items", "proformas", "proforma_items", "receipts", "credit_notes", "delivery_notes", "delivery_note_items", "accounts", "vouchers", "voucher_lines", "stock_movements", "audit_logs", "suppliers", "purchase_orders", "purchase_order_items", "purchases", "purchase_items", "vendor_payments"];

function validateRestoreFile(file: BooksFile) {
  if (file?.version !== 1 || !isKnownBackupApp(file?.app) || !file.tables || typeof file.tables !== "object" || Array.isArray(file.tables)) throw new Error("Restore stopped. This is not a supported complete books backup. Nothing was changed.");
  if (file.table_manifest !== undefined && (!Array.isArray(file.table_manifest) || file.table_manifest.some((name) => typeof name !== "string" || !TABLES.includes(name)))) throw new Error("Restore stopped. The backup table manifest is invalid or from a newer version. Nothing was changed.");
  const required = new Set([...CORE_RESTORE_TABLES, ...(file.table_manifest || [])]);
  for (const table of required) if (!Array.isArray(file.tables[table])) throw new Error(`Restore stopped. ${table} is missing or is not a table array. The backup is incomplete. Nothing was changed.`);
  for (const [table, rows] of Object.entries(file.tables)) {
    if (!Array.isArray(rows) || rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))) throw new Error(`Restore stopped. ${table} has invalid rows. Nothing was changed.`);
  }
}

export async function restoreBooksTables(
  sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> },
  file: BooksFile,
  opts?: { expect?: CountryRef },
) {
  renameLegacyBackupTables(file);
  validateRestoreFile(file);
  assertYearEndBackup(file);
  // A backup replaces the books only when it is from the same country as this company. Checked before anything is touched.
  assertBackupCountry(file, opts?.expect ?? (await openBooksCountry(sql)));
  const before = await existingPublicTables(sql);
  if (before.has("year_end_runs")) {
    const history = await sql.query<{ n: number }>("select count(*)::int as n from year_end_runs");
    if (Number(history[0]?.n)) throw new Error("This company has immutable year-end history. Restore the backup as a new company; in-place restore cannot erase closing or reopening records.");
  }
  if ((file.tables.year_end_periods?.length || file.tables.year_end_runs?.length) &&
      (!Array.isArray(file.tables.year_end_runs) || !Array.isArray(file.tables.year_end_periods) || !file.tables.year_end_config?.length)) throw new Error("Backup has incomplete year-end history.");
  if (!file.table_manifest) {
    // Save replay receipts describe the replaced books; pre-feature backups have none to restore.
    const missing = [];
    for (const table of TABLES) {
      if (table in file.tables || !before.has(table) || table === "year_end_config" || table === "year_end_guard" || table === "save_requests") continue;
      if ((await sql.query(`select 1 as present from ${table} limit 1`)).length) missing.push(table);
    }
    if (missing.length) {
      // A new company may hold default unit/configuration seeds; an in-use company must never silently lose newer rows.
      const activity = ["customers", "suppliers", "items", "invoices", "receipts", "purchases", "vendor_payments", "vouchers", "employees"];
      for (const table of activity) {
        if (before.has(table) && (await sql.query(`select 1 as present from ${table} limit 1`)).length) throw new Error(`Restore stopped. The older backup is missing ${missing.join(", ")}, which holds data in this company. Restore it as a new company instead. Nothing was changed.`);
      }
    }
  }
  // Old backups made before Fix 337 still carry their pictures: put them back into a Pictures folder of this company.
  // A backup without pictures restores normally; a picture that is not on this PC is simply left out of the print.
  if(Object.keys(file.ro_pictures||{}).length){
    const companyName=String(file.tables.settings?.find(row=>row.id==='company')?.company_name||'Company');
    const folder=String(await roPictureCall('newFolder',{companyName}));
    await roPictureCall('restore',{folder,files:file.ro_pictures});
    file={...file,tables:{...file.tables,settings:file.tables.settings.map(row=>row.id==='company'?{...row,ro_picture_folder:folder}:row)}};
  }
  await sql.query("begin");
  try {
    await sql.query("savepoint sp_defer");
    await sql.query("set constraints all deferred");
    await sql.query("release savepoint sp_defer");
  } catch {
    try {
      await sql.query("rollback to savepoint sp_defer");
    } catch {
      /* ignore */
    }
  }
  try {
    await deleteTablesIfPresent(sql, DELETE_ORDER);
    for (const table of TABLES) {
      const rows = file.tables[table] || [];
      const have = await existingColumns(sql, table);
      const json = rows.length ? await jsonColumns(sql, table) : new Set<string>();
      let columns: string[] = [], params: unknown[] = [], tuples: string[] = [];
      let bytes = 0;
      const flush = async () => {
        if (!tuples.length) return;
        const names = columns.map((name) => `"${name.replace(/"/g, '""')}"`).join(", ");
        await sql.query(`insert into ${table} (${names}) values ${tuples.join(", ")}`, params);
        params = []; tuples = []; bytes = 0;
      };
      for (const row of rows) {
        const cols = Object.keys(row).filter((c) => have.has(c.toLowerCase()));
        if (!cols.length) continue;
        const values = cols.map((name) => json.has(name.toLowerCase()) ? jsonColumnValue(row[name], Boolean(file.table_manifest)) : row[name]);
        // Conservative UTF-8/placeholder allowance; a single oversized row retains the former single-row behavior.
        const rowBytes = JSON.stringify(values, (_key, value) => typeof value === "bigint" ? String(value) : value).length * 4 + cols.length * 8;
        const sameColumns = cols.length === columns.length && cols.every((name, i) => name === columns[i]);
        if (tuples.length && (!sameColumns || tuples.length >= 200 || params.length + values.length > 60000 || bytes + rowBytes > 256 * 1024)) await flush();
        if (!tuples.length) columns = cols;
        tuples.push(`(${values.map((_, i) => `$${params.length + i + 1}`).join(", ")})`);
        params.push(...values); bytes += rowBytes;
      }
      await flush();
    }
    await sql.query("commit");
    for (const table of TABLES) {
      if ((file.tables[table]?.length || 0) < ANALYZE_MIN_ROWS) continue;
      if (!/^[a-z0-9_]+$/i.test(table)) continue;
      await sql.query(`analyze ${table}`).catch(() => undefined);
    }
    resetSchemaReady();
  } catch (err) {
    try {
      await sql.query("rollback");
    } catch {
      /* ignore */
    }
    throw err;
  }
}

/** Tables that stay per PC: replay receipts of saves, the Developer's own action record, and the closed-year guard counter that this PC's own triggers move on every write. */
export const SYNC_SKIP_TABLES = ["save_requests", "developer_actions", "year_end_guard"];

export type SyncStats = { tables: number; inserted: number; updated: number; deleted: number; replaced: number; unchanged: number; changedTables: string[] };

async function primaryKeys(sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> }) {
  const rows = await sql.query<{ t: string; col: string }>(
    `select c.relname as t, a.attname as col
       from pg_index i
       join pg_class c on c.oid = i.indrelid
       join pg_namespace n on n.oid = c.relnamespace
       join lateral unnest(i.indkey) with ordinality as k(attnum, ord) on true
       join pg_attribute a on a.attrelid = c.oid and a.attnum = k.attnum
      where i.indisprimary and n.nspname = 'public'
      order by c.relname, k.ord`,
  );
  const map = new Map<string, string[]>();
  for (const r of rows) map.set(String(r.t), [...(map.get(String(r.t)) || []), String(r.col)]);
  return map;
}

/**
 * Fix 386: make this company hold exactly what the other PC's export holds, writing only the rows that differ (new, changed, removed).
 * One transaction. Afterwards this PC's own export is compared with the file; any difference rolls everything back.
 * Not a merge: a row that exists only here is removed, a row that differs here is overwritten.
 */
export async function syncBooksTables(
  sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> },
  file: BooksFile,
  opts?: { expect?: CountryRef },
): Promise<SyncStats> {
  const { planTable, differences } = await import("@/lib/books-sync-diff");
  renameLegacyBackupTables(file);
  validateRestoreFile(file);
  assertYearEndBackup(file);
  assertBackupCountry(file, opts?.expect ?? (await openBooksCountry(sql)));
  const have = await existingPublicTables(sql);
  if (have.has("year_end_runs")) {
    const history = await sql.query<{ n: number }>("select count(*)::int as n from year_end_runs");
    if (Number(history[0]?.n)) throw new Error("This company has immutable year-end history. Pull is not possible; restore the other PC's backup as a new company instead.");
  }
  const skip = new Set(SYNC_SKIP_TABLES);
  const tables = TABLES.filter((t) => !skip.has(t) && have.has(t) && Array.isArray(file.tables[t]));
  const mine = await exportBooksFrom(sql);
  const pks = await primaryKeys(sql);
  const plans = tables.map((t) => planTable(t, mine.tables[t] || [], file.tables[t], pks.get(t) || []));
  const stats: SyncStats = { tables: 0, inserted: 0, updated: 0, deleted: 0, replaced: 0, unchanged: 0, changedTables: [] };
  for (const p of plans) {
    stats.unchanged += p.unchanged;
    if (p.mode === "same") continue;
    stats.tables += 1; stats.changedTables.push(p.table);
    stats.inserted += p.insert.length; stats.updated += p.update.length; stats.deleted += p.remove.length;
    if (p.mode === "replace") stats.replaced += p.replaceRows.length;
  }
  if (!stats.tables) return stats;
  const byTable = new Map(plans.map((p) => [p.table, p]));
  const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;
  await sql.query("begin");
  try {
    try {
      await sql.query("savepoint sp_defer");
      await sql.query("set constraints all deferred");
      await sql.query("release savepoint sp_defer");
    } catch {
      try { await sql.query("rollback to savepoint sp_defer"); } catch { /* ignore */ }
    }
    // Fix 387: the writes are a list of small steps. A step that breaks a foreign key or a unique rule only because another step has not
    // run yet (a removed journal still named by a changed settlement, a new document number held by a removed row) is tried again after the
    // others. Each step has its own savepoint. Nothing is committed before the final proof below.
    type Step = { run: () => Promise<void>; split?: () => Step[] };
    const colsOf = new Map<string, Set<string>>();
    const jsonOf = new Map<string, Set<string>>();
    for (const table of tables) {
      colsOf.set(table, await existingColumns(sql, table));
      jsonOf.set(table, await jsonColumns(sql, table));
    }
    const deleteStep = (table: string, keys: unknown[][]): Step => {
      const pk = pks.get(table) || [];
      return {
        run: async () => {
          for (let i = 0; i < keys.length; i += 200) {
            const part = keys.slice(i, i + 200);
            const params: unknown[] = [];
            const tuples = part.map((key) => `(${key.map((v) => { params.push(v); return `$${params.length}`; }).join(", ")})`);
            await sql.query(`delete from ${table} where (${pk.map(quote).join(", ")}) in (${tuples.join(", ")})`, params);
          }
        },
        split: keys.length > 1 ? () => keys.map((k) => deleteStep(table, [k])) : undefined,
      };
    };
    const writeStep = (table: string, rows: Record<string, unknown>[], keyed: boolean): Step => ({
      run: async () => {
        const cols = colsOf.get(table) || new Set<string>();
        const json = jsonOf.get(table) || new Set<string>();
        const pk = keyed ? (pks.get(table) || []) : [];
        let columns: string[] = [], params: unknown[] = [], tuples: string[] = [];
        const flush = async () => {
          if (!tuples.length) return;
          const names = columns.map(quote).join(", ");
          const update = columns.filter((c) => !pk.includes(c));
          const tail = pk.length ? (update.length ? ` on conflict (${pk.map(quote).join(", ")}) do update set ${update.map((c) => `${quote(c)} = excluded.${quote(c)}`).join(", ")}` : ` on conflict (${pk.map(quote).join(", ")}) do nothing`) : "";
          await sql.query(`insert into ${table} (${names}) values ${tuples.join(", ")}${tail}`, params);
          params = []; tuples = [];
        };
        for (const row of rows) {
          const use = Object.keys(row).filter((c) => cols.has(c.toLowerCase()));
          if (!use.length) continue;
          const values = use.map((name) => json.has(name.toLowerCase()) ? jsonColumnValue(row[name], true) : row[name]);
          const same = use.length === columns.length && use.every((name, i) => name === columns[i]);
          if (tuples.length && (!same || tuples.length >= 200 || params.length + values.length > 60000)) await flush();
          if (!tuples.length) columns = use;
          tuples.push(`(${values.map((_, i) => `$${params.length + i + 1}`).join(", ")})`);
          params.push(...values);
        }
        await flush();
      },
      split: rows.length > 1 ? () => rows.map((r) => writeStep(table, [r], keyed)) : undefined,
    });
    let steps: Step[] = [];
    for (const table of DELETE_ORDER) {
      const p = byTable.get(table);
      if (!p || p.mode === "same") continue;
      if (p.mode === "replace") steps.push({ run: async () => { await sql.query(`delete from ${table}`); } });
      else for (let i = 0; i < p.remove.length; i += 200) steps.push(deleteStep(table, p.remove.slice(i, i + 200)));
    }
    for (const table of TABLES) {
      const p = byTable.get(table);
      if (!p || p.mode === "same") continue;
      const rows = p.mode === "replace" ? p.replaceRows : [...p.insert, ...p.update];
      if (rows.length) steps.push(writeStep(table, rows, p.mode === "keyed"));
    }
    let lastError: unknown = null;
    for (let guard = 0; steps.length && guard < 10000; guard += 1) {
      const failed: Step[] = [];
      let progress = false;
      for (const step of steps) {
        await sql.query("savepoint sp_sync_step");
        try {
          await step.run();
          await sql.query("release savepoint sp_sync_step");
          progress = true;
        } catch (err) {
          lastError = err;
          await sql.query("rollback to savepoint sp_sync_step");
          await sql.query("release savepoint sp_sync_step");
          failed.push(step);
        }
      }
      steps = failed;
      if (!steps.length) break;
      if (!progress) {
        // A whole round failed: look at the rows one by one, they may not all wait for something that is missing.
        const split = steps.flatMap((s) => (s.split ? s.split() : [s]));
        if (split.length === steps.length) throw lastError;
        steps = split;
      }
    }
    if (steps.length) throw lastError ?? new Error("Pull could not write every row.");
    // Proof: the books now hold exactly what the other PC sent.
    const after = await exportBooksFrom(sql);
    const bad = differences(after.tables, file.tables, tables, pks);
    if (bad.length) throw new Error(`Pull stopped and nothing was changed: ${bad.slice(0, 5).join(", ")} did not match the other PC after writing.`);
    await sql.query("commit");
    resetSchemaReady();
  } catch (err) {
    try { await sql.query("rollback"); } catch { /* ignore */ }
    throw err;
  }
  return stats;
}

export async function importBooksInto(
  sql: { query: <T>(text: string, params?: unknown[]) => Promise<T[]> },
  file: BooksFile,
  opts?: { expect?: CountryRef },
) {
  if (!isKnownBackupApp(file?.app) || !file.tables) {
    throw new Error("This is not a books backup file.");
  }
  renameLegacyBackupTables(file);
  validateRestoreFile(file);
  const open = opts?.expect ?? (await openBooksCountry(sql));
  assertBackupCountry(file, open);
  const { ensureLedgerSchema } = await import("@/lib/books-repair");
  const { ensurePayrollSchema } = await import("@/lib/payroll-schema");
  await ensurePayrollSchema(sql as Awaited<ReturnType<typeof getLocalSql>>);
  await ensureLedgerSchema(sql as Awaited<ReturnType<typeof getLocalSql>>);
  await prepareFeatureTables(sql, "Restore");
  await restoreBooksTables(sql, file, { expect: open });
  await ensureLedgerSchema(sql as Awaited<ReturnType<typeof getLocalSql>>);
  // An older backup has no country in its settings row; the company keeps the country it had (written only while empty).
  const choice = countryChoice(open.code);
  if (choice) {
    try {
      await writeCountryOnce(sql as Parameters<typeof writeCountryOnce>[0], choice);
    } catch {
      /* the books are restored; an empty country is read as the default */
    }
  }
}

export async function importBooks(file: BooksFile, opts?: { expect?: CountryRef }) {
  const { booksRestore } = await import("@/lib/server/books-admin");
  await booksRestore({ data: { file, ...(opts?.expect ? { expect: opts.expect } : {}) } });
}

export async function pickBooksFolder(): Promise<string> {
  const picker = window as Window & {
    showDirectoryPicker?: (opts?: { mode?: string }) => Promise<FileSystemDirectoryHandle>;
  };
  if (!picker.showDirectoryPicker) {
    throw new Error("Use Microsoft Edge or Chrome on Windows to choose a folder on this PC.");
  }
  const dir = await picker.showDirectoryPicker({ mode: "readwrite" });
  await putHandle(dir);
  await writeBackupToFolder(dir);
  return dir.name;
}

async function writeBackupToFolder(dir: FileSystemDirectoryHandle) {
  const data = await exportBooks();
  const json = await encodeBooksBackup(data);
  const file = await dir.getFileHandle("sjmr-books.json", { create: true });
  const writable = await file.createWritable();
  await writable.write(json);
  await writable.close();
}

let backupTimer: number | undefined;

export function scheduleFolderBackup() {
  if (typeof window === "undefined") return;
  window.clearTimeout(backupTimer);
  backupTimer = window.setTimeout(() => {
    void (async () => {
      const dir = await getSavedFolderHandle();
      if (!dir) return;
      try {
      const perm = await (
        dir as FileSystemDirectoryHandle & {
          requestPermission?: (opts: { mode: string }) => Promise<string>;
        }
      ).requestPermission?.({ mode: "readwrite" });
        if (perm && perm !== "granted") return;
      } catch {
        return;
      }
      try {
        await writeBackupToFolder(dir);
      } catch {
        /* folder may have been moved */
      }
    })();
  }, 1500);
}

export async function loadBooksFromFile(file: File) {
  const text = await file.text();
  const parsed = JSON.parse(await decryptBooksJson(text)) as BooksFile;
  await importBooks(parsed);
  await resetLocalSql();
}

