import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { currentSchemaStamp, schemaStampMatches, writeSchemaStamp, BOOKS_READY_VERSION } from "./ensure-auth.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const g = globalThis as { __SJMR_BUILD__?: string };

function sqlOf(pg: PGlite) {
  return {
    query: async (text: string, params: unknown[] = []) => (await pg.query(text, params)).rows,
  } as never;
}

test("Fix 165: the schema stamp is written after the prepare steps and skips them for the same build only", async () => {
  const pg = new PGlite();
  await pg.exec("create table settings (id text primary key, schema_stamp text); insert into settings (id) values ('company')");
  const sql = sqlOf(pg);
  g.__SJMR_BUILD__ = "";
  assert.equal(currentSchemaStamp(), null, "no build id = never skip");
  assert.equal(await schemaStampMatches(sql), false);
  g.__SJMR_BUILD__ = "abc1234";
  assert.equal(currentSchemaStamp(), `abc1234:${BOOKS_READY_VERSION}`);
  assert.equal(await schemaStampMatches(sql), false, "nothing written yet");
  await writeSchemaStamp(sql);
  assert.equal(await schemaStampMatches(sql), true);
  g.__SJMR_BUILD__ = "def5678";
  assert.equal(await schemaStampMatches(sql), false, "a new build prepares the books again");
  g.__SJMR_BUILD__ = undefined;
  await pg.close();
});

test("Fix 165: books without the column prepare as before (no throw)", async () => {
  const pg = new PGlite();
  await pg.exec("create table settings (id text primary key); insert into settings (id) values ('company')");
  g.__SJMR_BUILD__ = "abc1234";
  assert.equal(await schemaStampMatches(sqlOf(pg)), false);
  await writeSchemaStamp(sqlOf(pg));
  g.__SJMR_BUILD__ = undefined;
  await pg.close();
});

test("Fix 165: wiring — prepare skip, migration, window build id, safety copy waits for a quiet moment, backups delayed and not doubled", () => {
  const seed = read("src/lib/ensure-seed.ts");
  assert.match(seed, /await schemaStampMatches\(sql\)\)\)\s*return;/);
  assert.equal((seed.match(/await writeSchemaStamp\(sql\)/g) || []).length, 2);
  assert.match(read("migrations/0085_schema_stamp.sql"), /add column if not exists schema_stamp text/);
  assert.match(read("src/lib/books-repair.ts"), /schema_stamp text/);
  assert.match(read("src/lib/local-db.ts"), /__SJMR_BUILD__/);
  const bs = read("desktop/books-server.mjs");
  assert.match(bs, /globalThis\.__SJMR_BUILD__ = commit/);
  assert.match(bs, /userQuietMs\(\) < USER_QUIET_MS && Date\.now\(\) - waited < 30 \* 60_000/); // Fix 955
  assert.equal((bs.match(/setInterval\(tick, 5 \* 60_000\)/g) || []).length, 1);
  assert.doesNotMatch(bs, /setTimeout\(tick, 5 \* 60_000\)/);
  assert.match(bs, /\[startup\] \$\{step\}/);
  const dm = read("src/lib/db-manage.ts");
  assert.match(dm, /window\.setTimeout\(tick, BACKUP_START_DELAY_MS\)/);
  assert.match(dm, /readSchedule\(id\)\.lastAt/);
  assert.match(dm, /heavyJobBlocked/);
});
