// Fix 750: planner statistics of PGlite books (real PGlite, no mocks).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { booksQuery, closeBooks, initBooks, statisticsTick } from "./books-server.mjs";
import { STATS_MIN_PAGES, refreshStatistics, staleStatisticsTables } from "./schema-heal.mjs";

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

async function books() {
  const pg = new PGlite();
  const query = async (text) => (await pg.query(text)).rows;
  await pg.exec(`
    create table big (id int primary key, note text);
    create table tiny (id int primary key);
    insert into tiny select g from generate_series(1, 20) g;
    insert into big select g, repeat('x', 120) from generate_series(1, 20000) g;`);
  return { pg, query };
}

test("a big table that was never analysed is listed, a small one is not", async () => {
  const { pg, query } = await books();
  assert.deepEqual(await staleStatisticsTables(query), ["big"]);
  const pages = (await query("select pg_relation_size('big'::regclass) / 8192 as p"))[0].p;
  assert.ok(Number(pages) >= STATS_MIN_PAGES);
  await pg.close();
});

test("refresh analyses the stale table once; the planner then knows the row count", async () => {
  const { pg, query } = await books();
  assert.equal(Number((await query("select reltuples from pg_class where relname = 'big'"))[0].reltuples), -1);
  assert.deepEqual(await refreshStatistics(query), ["big"]);
  assert.ok(Number((await query("select reltuples from pg_class where relname = 'big'"))[0].reltuples) > 15000);
  assert.deepEqual(await staleStatisticsTables(query), [], "nothing to do the second time");
  assert.deepEqual(await refreshStatistics(query), []);
  await pg.close();
});

test("a table that has grown to more than twice its analysed size is listed again", async () => {
  const { pg, query } = await books();
  await refreshStatistics(query);
  await pg.exec("insert into big select g, repeat('y', 120) from generate_series(20001, 30000) g");
  assert.deepEqual(await staleStatisticsTables(query), [], "50% growth is not stale");
  await pg.exec("insert into big select g, repeat('z', 120) from generate_series(30001, 70000) g");
  assert.deepEqual(await staleStatisticsTables(query), ["big"]);
  assert.deepEqual(await refreshStatistics(query), ["big"]);
  assert.deepEqual(await staleStatisticsTables(query), []);
  await pg.close();
});

test("a failing statement or a failing look never throws", async () => {
  assert.deepEqual(await refreshStatistics(async () => { throw new Error("books closed"); }), []);
  const seen = [];
  const out = await refreshStatistics(async (text) => {
    seen.push(text);
    if (/^select/i.test(text)) return [{ name: "a" }, { name: "b;drop table x" }, { name: "c" }];
    if (text.includes('"a"')) throw new Error("locked");
    return [];
  });
  assert.deepEqual(out, ["c"], "a bad name is never run, one failure does not stop the others");
  assert.equal(seen.filter((t) => /^analyze/.test(t)).length, 2);
});

test("the real books server analyses big tables that have no statistics and leaves the rest alone", { timeout: 300000 }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix750-"));
  const quiet = process.env.SJMR_STATS_QUIET_MS;
  process.env.SJMR_STATS_QUIET_MS = "0";
  try {
    await initBooks(root);
    await booksQuery("create table fix750_big (id int primary key, note text)", []);
    await booksQuery("insert into fix750_big select g, repeat('x', 120) from generate_series(1, 20000) g", []);
    const before = (await booksQuery("select reltuples from pg_class where relname = 'fix750_big'", []))[0].reltuples;
    assert.equal(Number(before), -1);
    const done = await statisticsTick();
    assert.ok(done.includes("fix750_big"), JSON.stringify(done));
    assert.ok(Number((await booksQuery("select reltuples from pg_class where relname = 'fix750_big'", []))[0].reltuples) > 15000);
    assert.deepEqual(await statisticsTick(), [], "the second look finds nothing");
    assert.ok((await booksQuery("select count(*)::int as n from settings", []))[0].n >= 0, "books still answer");
  } finally {
    if (quiet === undefined) delete process.env.SJMR_STATS_QUIET_MS; else process.env.SJMR_STATS_QUIET_MS = quiet;
    await closeBooks().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("books server runs it only for PGlite books, in a quiet moment, from the protection loop", () => {
  const src = read("desktop/books-server.mjs");
  const tick = src.slice(src.indexOf("export async function statisticsTick"), src.indexOf("let protectionTimer"));
  assert.match(tick, /openEngine === "native"/);
  assert.match(tick, /txSession \|\| pgInTx \|\| queue\.length \|\| pumping/);
  assert.match(tick, /userQuietMs\(\) < Number\(process\.env\.SJMR_STATS_QUIET_MS \?\? USER_QUIET_MS\)/);
  assert.match(tick, /runSql\("__stats__"/);
  assert.match(src, /void statisticsTick\(\)\.catch/);
  assert.match(src, /statsFirstTimer = setTimeout\(\(\) => void statisticsTick/);
});
