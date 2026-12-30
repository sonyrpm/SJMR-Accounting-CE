import type { Sql } from "@/lib/db";
import { ensureSeeded } from "@/lib/ensure-seed";
import { primeActiveRegime } from "@/lib/tax/active";

const g = globalThis as typeof globalThis & {
  __awSeeded__?: Promise<void>;
};

export async function appSql(): Promise<Sql> {
  // Main PC running an action itself (Fix 117): the books server gives this request its own short connection.
  const own = (globalThis as { __sjmrRequestSql?: () => Sql | undefined }).__sjmrRequestSql?.();
  if (own) {
    await primeActiveRegime(own);
    return own;
  }
  if (typeof window !== "undefined") {
    const { getLocalSql } = await import("@/lib/local-db");
    const local = await getLocalSql();
    await primeActiveRegime(local);
    return local;
  }
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  g.__awSeeded__ ??= ensureSeeded(sql).catch((err) => {
    g.__awSeeded__ = undefined;
    throw err;
  });
  await g.__awSeeded__;
  await primeActiveRegime(sql);
  return sql;
}

const txDepth = new WeakMap<object, number>();

/** One transaction. A save already inside a transaction uses a savepoint, so a later failure rolls the whole save back. */
export async function withTx<T>(sql: Sql, fn: () => Promise<T>): Promise<T> {
  const depth = txDepth.get(sql) || 0;
  if (depth > 0) {
    const name = `sjmr_tx_${depth}`;
    await sql.query(`savepoint ${name}`);
    txDepth.set(sql, depth + 1);
    try {
      const result = await fn();
      await sql.query(`release savepoint ${name}`);
      return result;
    } catch (err) {
      try {
        await sql.query(`rollback to savepoint ${name}`);
      } catch {
        txDepth.set(sql, 0);
      }
      throw err;
    } finally {
      if ((txDepth.get(sql) || 0) > 0) txDepth.set(sql, depth);
    }
  }
  try {
    await sql.query("begin");
  } catch (err) {
    txDepth.set(sql, 0);
    throw err;
  }
  txDepth.set(sql, 1);
  try {
    const result = await fn();
    await sql.query("commit");
    return result;
  } catch (err) {
    try {
      await sql.query("rollback");
    } catch {
      /* ignore */
    }
    throw err;
  } finally {
    txDepth.set(sql, 0);
  }
}

function isSavepointTxError(err: unknown) {
  const msg = err instanceof Error ? err.message : String(err);
  return /savepoint/i.test(msg) && /transaction/i.test(msg);
}

/** SAVEPOINT works only inside BEGIN. Login/demo seed may post journals without an outer transaction. */
export async function beginSavepoint(sql: Sql, name: string): Promise<"sp" | "tx"> {
  try {
    await sql.query(`savepoint ${name}`);
    return "sp";
  } catch (err) {
    if (!isSavepointTxError(err)) throw err;
    try {
      await sql.query("rollback");
    } catch {
      /* no aborted transaction */
    }
    await sql.query("begin");
    await sql.query(`savepoint ${name}`);
    return "tx";
  }
}

export async function releaseSavepoint(sql: Sql, name: string, mode: "sp" | "tx") {
  try {
    await sql.query(`release savepoint ${name}`);
  } catch {
    /* ignore */
  }
  if (mode === "tx") await sql.query("commit");
}

export async function rollbackSavepoint(sql: Sql, name: string, mode: "sp" | "tx") {
  try {
    await sql.query(`rollback to savepoint ${name}`);
  } catch {
    /* ignore */
  }
  if (mode === "tx") {
    try {
      await sql.query("rollback");
    } catch {
      /* ignore */
    }
  }
}

export function asNum(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = parseFloat(String(v ?? "0"));
  return Number.isFinite(n) ? n : 0;
}

export function asStr(v: unknown): string {
  return v == null ? "" : String(v);
}

export function asBool(v: unknown): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const s = String(v ?? "").toLowerCase();
  return s === "t" || s === "true" || s === "1";
}

export function asDate(v: unknown): string {
  if (!v) return "";
  if (typeof v === "string") {
    const m = v.match(/(\d{4}-\d{2}-\d{2})/);
    return m ? m[1] : v.slice(0, 10);
  }
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    const y = v.getFullYear();
    const mo = String(v.getMonth() + 1).padStart(2, "0");
    const d = String(v.getDate()).padStart(2, "0");
    return `${y}-${mo}-${d}`;
  }
  const s = String(v);
  const m = s.match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s.slice(0, 10);
}
