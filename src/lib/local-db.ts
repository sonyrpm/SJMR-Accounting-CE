import { pendingMigrations } from "../../scripts/migration-plan.mjs";
import type { Sql } from "@/lib/db";
import { BOOKS_IDB } from "@/lib/legacy-ids";

const OID_INT8 = 20;
const OID_DATE = 1082;
const OID_INTERVAL = 1186;
const identity = (v: string) => v;

const g = globalThis as typeof globalThis & {
  __awLocalSql__?: Promise<Sql>;
  __awLocalPg__?: Promise<import("@electric-sql/pglite").PGlite>;
  __awBooksReady__?: Promise<void>;
  __awBooksReadyJob__?: Promise<void>;
};

function toSql(run: <T>(text: string, params: unknown[]) => Promise<T[]>): Sql {
  const sql = (async <T = Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T[]> => {
    let text = strings[0];
    for (let i = 0; i < values.length; i += 1) text += `$${i + 1}${strings[i + 1]}`;
    return run<T>(text, values);
  }) as unknown as Sql;
  sql.query = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => run<T>(text, params);
  return sql;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (v) => {
        window.clearTimeout(t);
        resolve(v);
      },
      (err) => {
        window.clearTimeout(t);
        reject(err);
      },
    );
  });
}

async function idbUsable(): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  try {
    await withTimeout(
      new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("sjmr-idb-probe");
        req.onsuccess = () => {
          try {
            req.result.close();
            indexedDB.deleteDatabase("sjmr-idb-probe");
          } catch {
            /* ignore */
          }
          resolve();
        };
        req.onerror = () => reject(req.error || new Error("IndexedDB blocked"));
      }),
      1500,
      "IndexedDB timed out",
    );
    return true;
  } catch {
    return false;
  }
}

async function migrate(pg: import("@electric-sql/pglite").PGlite) {
  await pg.exec(
    "create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())",
  );
  const migrations = import.meta.glob("/migrations/*.sql", {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;
  const doneRows = await pg.query<{ name: string }>("select name from _migrations");
  const done = doneRows.rows.map((r) => r.name);
  for (const { name, path } of pendingMigrations(Object.keys(migrations), done)) {
    await pg.transaction(async (tx) => {
      await tx.exec(migrations[path]);
      await tx.query("insert into _migrations (name) values ($1)", [name]);
    });
  }
}

async function createPg(dataDir: string) {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite(dataDir, {
    parsers: {
      [OID_INT8]: Number,
      [OID_DATE]: identity,
      [OID_INTERVAL]: identity,
    },
  });
  await pg.waitReady;
  await migrate(pg);
  return pg;
}

async function deleteIdb(name: string) {
  if (typeof indexedDB === "undefined") return;
  await new Promise<void>((resolve) => {
    const done = () => resolve();
    const timer = window.setTimeout(done, 2000);
    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = req.onerror = req.onblocked = () => {
        window.clearTimeout(timer);
        done();
      };
    } catch {
      window.clearTimeout(timer);
      done();
    }
  });
}

async function wipeBooksIdb() {
  const names = [BOOKS_IDB, `/${BOOKS_IDB}`, `/pglite/${BOOKS_IDB}`];
  if (typeof indexedDB !== "undefined" && "databases" in indexedDB) {
    try {
      const dbs = await indexedDB.databases();
      for (const db of dbs) {
        if (db.name && /(^|\/)(sjmr-books|pglite)/i.test(db.name) && !/backup|vault|-fs/i.test(db.name)) {
          names.push(db.name);
        }
      }
    } catch {
      /* Safari */
    }
  }
  for (const name of [...new Set(names)]) await deleteIdb(name);
}

let seedEmptyNext = false;

export function requestEmptySeed() {
  seedEmptyNext = true;
}

export { wipeBooksIdb };

function preferMemory() {
  if (typeof window === "undefined") return true;
  return false;
}

async function openPglite() {
  g.__awLocalPg__ ??= (async () => {
    const useIdb = !preferMemory() && (await idbUsable());
    if (useIdb) {
      try {
        return await createPg(`idb://${BOOKS_IDB}`);
      } catch (err) {
        console.warn("IndexedDB books failed, using temporary memory (books on disk were not erased)", err);
      }
    }
    return createPg(`memory://${BOOKS_IDB}`);
  })().catch((err) => {
    g.__awLocalPg__ = undefined;
    throw err;
  });
  return g.__awLocalPg__;
}

function startBooksReady(
  sql: Sql,
  opts: { empty: boolean; brandNew: boolean },
) {
  g.__awBooksReady__ ??= import("@/lib/ensure-seed")
    .then((m) => m.ensureBooksReady(sql, opts))
    .catch((err) => {
      g.__awBooksReady__ = undefined;
      throw err;
    });
  return g.__awBooksReady__;
}

/** Postgres for the books — stored on this computer (IndexedDB) or on the office LAN server. */
export async function getLocalSql(): Promise<Sql> {
  if (typeof window === "undefined") {
    throw new Error("The books database runs on this computer's browser only.");
  }
  g.__awLocalSql__ ??= (async () => {
    const { readDesktopState, lanSql, booksBackendFor, rememberedServerMode, BOOKS_SERVICE_UNREACHABLE } = await import("@/lib/lan-sql");
    const { officeBridge } = await import("@/lib/office-bridge");
    const state = await readDesktopState();
    if (state.state === "installed" && (state.meta as { commit?: string }).commit) {
      (globalThis as { __SJMR_BUILD__?: string }).__SJMR_BUILD__ = String((state.meta as { commit?: string }).commit);
    }
    const backend = booksBackendFor(state, { bridge: Boolean(officeBridge()), remembered: rememberedServerMode() });
    if (backend === "blocked") throw new Error(BOOKS_SERVICE_UNREACHABLE);
    if (backend === "server") {
      if (typeof officeBridge()?.hostPdfToken === "function") {
        const { booksStatus } = await import("@/lib/lan-sql");
        const status = await booksStatus();
        if (!status) throw new Error(BOOKS_SERVICE_UNREACHABLE);
        if (status.firstSetupRequired) throw new Error("Complete company setup before opening the books.");
      }
      const sql = lanSql();
      // When actions run on the server, it owns schema/admin preparation for every window, including staff on the main PC.
      // A host token does not grant a signed-in staff member permission to bootstrap administrator credentials.
      if (!seedEmptyNext) {
        const { fnStatus, forgetFnStatus, MAIN_PC_UNREACHABLE } = await import("@/lib/server-fn-client");
        const status = await fnStatus();
        // Not answered, or raw SQL is refused: never prepare the books with raw SQL from this device (the cached open is cleared on error).
        if (status.failed) {
          forgetFnStatus();
          throw new Error(MAIN_PC_UNREACHABLE);
        }
        if (status.closed) return sql;
        if ((await fnStatus()).mode === "all") return sql;
      }
      const { ensureAuthReady } = await import("@/lib/ensure-auth");
      const auth = await ensureAuthReady(sql, { empty: seedEmptyNext });
      const empty = seedEmptyNext;
      seedEmptyNext = false;
      startBooksReady(sql, { empty, brandNew: auth.brandNew });
      return sql;
    }
    const pg = await openPglite();
    const sql = toSql(async <T>(text: string, params: unknown[]) => {
      const result = await pg.query<T>(text, params);
      return result.rows;
    });
    const { ensureAuthReady } = await import("@/lib/ensure-auth");
    const auth = await ensureAuthReady(sql, { empty: seedEmptyNext });
    const empty = seedEmptyNext;
    seedEmptyNext = false;
    startBooksReady(sql, { empty, brandNew: auth.brandNew });
    return sql;
  })().catch((err) => {
    console.error("Opening the books failed", err);
    g.__awLocalSql__ = undefined;
    throw err;
  });
  return g.__awLocalSql__;
}

/** Start opening the books as soon as the sign-in screen appears. */
export function warmupBooks(): Promise<Sql> {
  return getLocalSql();
}

/** Wait until payroll/ledger maintenance (and first-time sample books) finished. */
export async function booksReady(): Promise<void> {
  await getLocalSql();
  if (g.__awBooksReady__) await g.__awBooksReady__;
}

export async function resetLocalSql() {
  g.__awLocalSql__ = undefined;
  g.__awLocalPg__ = undefined;
  g.__awBooksReady__ = undefined;
  g.__awBooksReadyJob__ = undefined;
}
