/**
 * The importer is now called CWV importer and its tables are cwv_*. Books and backups made before that rename
 * still carry the older table names. This file is the ONLY place those older names are written down: the books
 * migration renames old tables in place, and restore reads an old backup's tables under the new names.
 */

/** Legacy storage name prefix of the CWV importer tables and indexes (old books and old backups only). */
const LEGACY_PREFIX = "vyapar_";
const CURRENT_PREFIX = "cwv_";

/** Old table name -> new table name. */
export const LEGACY_TABLE_RENAMES = Object.freeze(
  Object.fromEntries(["maps", "imports", "import_rows", "line_units"].map((s) => [LEGACY_PREFIX + s, CURRENT_PREFIX + s])),
);

/** Old index name -> new index name, for the named indexes created by feature-schema. Primary keys are found per table. */
export const LEGACY_INDEX_RENAMES = Object.freeze(
  Object.fromEntries(["maps_kind_source", "import_identity"].map((s) => [LEGACY_PREFIX + s, CURRENT_PREFIX + s])),
);

/** @param {string} name */
function renamedIndex(name) {
  return name.startsWith(LEGACY_PREFIX) ? CURRENT_PREFIX + name.slice(LEGACY_PREFIX.length) : name;
}

/** @param {unknown} result */
function rowsOf(result) {
  if (Array.isArray(result)) return result;
  const rows = /** @type {{ rows?: unknown }} */ (result)?.rows;
  return Array.isArray(rows) ? rows : [];
}

/**
 * @param {{ query: (text: string, params?: unknown[]) => Promise<unknown> }} sql
 * @param {string} name
 */
async function exists(sql, name) {
  const row = /** @type {Record<string, unknown> | undefined} */ (rowsOf(await sql.query("select to_regclass($1)::text as r", [`public.${name}`]))[0]);
  return Boolean(row && row.r);
}

/**
 * @param {{ query: (text: string, params?: unknown[]) => Promise<unknown> }} sql
 * @param {string} table
 */
async function isEmpty(sql, table) {
  return rowsOf(await sql.query(`select 1 from ${table} limit 1`)).length === 0;
}

/**
 * Idempotent: old table present and new missing -> ALTER TABLE ... RENAME (rows, keys and indexes move with it).
 * If both exist and the new one is still empty (it was created before this ran), the empty new table is dropped and the old
 * one renamed. An empty old table next to a filled new one is dropped. If both hold rows nothing is touched, so no imported row is ever lost. Plain SQL: PGlite and native PostgreSQL.
 * @param {{ query: (text: string, params?: unknown[]) => Promise<unknown> }} sql
 */
export async function renameLegacyImporterTables(sql) {
  for (const [oldName, newName] of Object.entries(LEGACY_TABLE_RENAMES)) {
    if (!(await exists(sql, oldName))) continue;
    if (await exists(sql, newName)) {
      if (!(await isEmpty(sql, newName))) {
        if (await isEmpty(sql, oldName)) await sql.query(`drop table ${oldName}`);
        continue;
      }
      await sql.query(`drop table ${newName}`);
    }
    await sql.query(`alter table ${oldName} rename to ${newName}`);
    const indexes = rowsOf(await sql.query("select indexname from pg_indexes where schemaname = 'public' and tablename = $1", [newName]));
    for (const row of indexes) {
      const from = String(/** @type {Record<string, unknown>} */ (row).indexname || "");
      const to = renamedIndex(from);
      if (to !== from && !(await exists(sql, to))) await sql.query(`alter index ${from} rename to ${to}`);
    }
  }
  for (const [from, to] of Object.entries(LEGACY_INDEX_RENAMES)) {
    if ((await exists(sql, from)) && !(await exists(sql, to))) await sql.query(`alter index ${from} rename to ${to}`);
  }
}

/**
 * Old backups: their tables object may use the old names. Move those rows under the new names (in place) so every restore path
 * reads them. A backup that somehow has both keeps the new-name rows when they are non-empty.
 * @template {{ tables?: Record<string, unknown> } | null | undefined} T
 * @param {T} file
 * @returns {T}
 */
export function renameLegacyBackupTables(file) {
  const tables = file && file.tables;
  if (!tables || typeof tables !== "object" || Array.isArray(tables)) return file;
  for (const [oldName, newName] of Object.entries(LEGACY_TABLE_RENAMES)) {
    if (!Object.prototype.hasOwnProperty.call(tables, oldName)) continue;
    const current = tables[newName];
    if (!Array.isArray(current) || current.length === 0) tables[newName] = tables[oldName];
    delete tables[oldName];
  }
  return file;
}
