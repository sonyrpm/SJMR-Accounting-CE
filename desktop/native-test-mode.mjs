// PSQL Phase 5 slice 2: "both test halves on native" (Plan v3 phase 5 exit). TEST RUNS ONLY.
// When SJMR_TEST_NATIVE_ADMIN (admin connection JSON) and SJMR_TEST_NATIVE_APP (app connection JSON) are set AND the books folder is
// a node:test temp folder (testRunSkipsFlush), a NEW empty company gets its own database in the disposable test cluster and a
// native-live descriptor, so the unchanged tests run against native PostgreSQL. Never active outside node --test temp folders;
// books that already hold PGlite data stay PGlite. Every native open is appended to SJMR_TEST_NATIVE_LOG for the real-native count.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
// pg is loaded only when a native company is used (the installer without pg still loads the books server)
const loadPg = async () => (await import("pg")).default;
import { testRunSkipsFlush } from "./books-flush.mjs";
import * as SD from "./storage-descriptor.mjs";

export function testNativeActive(dir, env = process.env) {
  return Boolean(env.SJMR_TEST_NATIVE_ADMIN && env.SJMR_TEST_NATIVE_APP && testRunSkipsFlush(dir, env));
}

function folderHasPglite(dir) {
  try { return fs.readdirSync(dir).some((n) => n === "PG_VERSION" || n === "base"); } catch { return false; }
}

export async function provisionTestNativeCompany(chosen, env = process.env) {
  if (!testNativeActive(chosen, env)) return false;
  const companyDir = SD.companyDirFor(chosen);
  process.env.SJMR_NATIVE_ENGINE = "1";
  process.env.SJMR_NATIVE_CONN = env.SJMR_TEST_NATIVE_APP;
  const existing = SD.readDescriptor(companyDir);
  if (existing) return existing.engine === "native";
  if (folderHasPglite(chosen)) return false;
  const admin = JSON.parse(env.SJMR_TEST_NATIVE_ADMIN);
  const db = `sjmr_t_${crypto.createHash("sha256").update(path.resolve(chosen)).digest("hex").slice(0, 20)}`;
  const run = async (database, sql) => { const c = new (await loadPg()).Client({ ...admin, database }); await c.connect(); try { return (await c.query(sql)).rows; } finally { await c.end().catch(() => {}); } };
  const has = (await run("postgres", `select 1 from pg_database where datname='${db}'`)).length;
  if (!has) {
    await run("postgres", `create database "${db}" owner sjmr_owner template template0 encoding 'UTF8' locale_provider builtin builtin_locale 'C.UTF-8' lc_collate 'C' lc_ctype 'C'`);
    await run(db, "revoke all on schema public from public; grant usage, create on schema public to sjmr_app");
    await run("postgres", `grant connect on database "${db}" to sjmr_app`);
  }
  const cluster = (await run("postgres", "select system_identifier::text c from pg_control_system()"))[0].c;
  fs.mkdirSync(companyDir, { recursive: true });
  SD.writeDescriptor(companyDir, { companyId: "test", engine: "native", state: "native-live", native: { database: db, clusterId: cluster }, migrationGeneration: 1, minClientVersion: null, firstNativeWriteAt: new Date().toISOString(), testMode: true });
  return true;
}

export function noteTestNativeOpen(database, env = process.env) {
  if (!env.SJMR_TEST_NATIVE_LOG) return;
  try { fs.appendFileSync(env.SJMR_TEST_NATIVE_LOG, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, database, test: env.NODE_TEST_CONTEXT ? process.argv.slice(-1)[0] : "" })}\n`); } catch { /* count only */ }
}
