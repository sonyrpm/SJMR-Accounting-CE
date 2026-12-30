import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { financialStockDetailSql } from "./financial-sums.ts";
import { visibleInterval } from "./visible-interval.ts";
import { idKeyedTables, stableRowOrder } from "./id-keyed-tables.ts";

const read = (file: string) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");

test("stock workings SQL reads the inventory vouchers with one semi-join, not a loop per voucher", async () => {
  const sql = financialStockDetailSql("v.status = 'POSTED'");
  assert.doesNotMatch(sql, /exists\s*\(select 1 from voucher_lines s/i);
  assert.match(sql, /v\.id in \(select s\.voucher_id from voucher_lines s where s\.account_code = any\(\$5::text\[\]\)\)/);
  const db = new PGlite();
  await db.exec(`create table year_end_legacy (journal_id text, treatment text);
    create table vouchers (id text primary key, voucher_date date, source_type text, status text);
    create table voucher_lines (id serial primary key, voucher_id text, account_code text, account_name text, debit numeric default 0, credit numeric default 0);
    insert into vouchers values ('a','2026-02-01','Purchase','POSTED'),('b','2026-03-01','Invoice','POSTED'),('c','2026-03-02','Invoice','POSTED'),('d','2025-12-01','Invoice','POSTED');
    insert into voucher_lines (voucher_id, account_code, debit, credit) values
      ('a','3000',50,0),('a','2000',0,50),
      ('b','12000',30,0),('b','3000',0,30),
      ('c','10000',0,10),('c','11000',10,0),
      ('d','12000',5,0),('d','3000',0,5);`);
  const rows = (await db.query<{ journal_id: string; account_code: string }>(sql, ["2026-12-31", "2026-01-01", false, "2026-01-01", ["3000"]])).rows;
  // a and b touch inventory in the period (both lines each); d touches it before the period (only its inventory line); c never.
  const key = rows.map((r) => `${r.journal_id}:${r.account_code}`).sort();
  assert.deepEqual(key, ["a:2000", "a:3000", "b:12000", "b:3000", "d:3000"]);
  await db.close();
});

test("the Logs screen does not carry before / after JSON it never shows", () => {
  const src = read("src/lib/server/masters.ts");
  const audit = src.slice(src.indexOf('name: "masters.listAudit"'), src.indexOf("let journalRows"));
  assert.doesNotMatch(audit, /old_data|new_data/);
  assert.match(audit, /before: null,\s*after: null/);
  const logs = read("src/routes/_authed/logs.tsx");
  assert.doesNotMatch(logs, /\.before\b|\.after\b/);
});

test("backup export and the Auditor snapshot sort by id alone where id is the only primary key", async () => {
  const db = new PGlite();
  await db.exec(`create table a (id text primary key, v text);
    create table b (id text, v text);
    create table c (id text, k text, primary key (id, k));
    create table d (code text primary key, v text);`);
  const keyed = await idKeyedTables({ query: async <T,>(text: string, params?: unknown[]) => (await db.query<T>(text, params as never)).rows });
  assert.deepEqual([...keyed], ["a"]);
  assert.equal(stableRowOrder("t", "a", keyed), "to_jsonb(t)->>'id'");
  assert.match(stableRowOrder("t", "b", keyed), /to_jsonb\(t\)::text collate "C"/);
  assert.match(stableRowOrder("t", "c", keyed), /collate "C"/);
  assert.match(stableRowOrder("t", "d", keyed), /collate "C"/);
  // An unreadable catalogue keeps the full tie-break for every table.
  const none = await idKeyedTables({ query: async () => { throw new Error("no catalogue"); } });
  assert.equal(none.size, 0);
  await db.close();
  assert.match(read("src/lib/local-backup.ts"), /stableRowOrder\("t", table, idKeyed\)/);
  assert.match(read("src/lib/server/auditor.ts"), /stableRowOrder\("r", name, idKeyed\)/);
  assert.doesNotMatch(read("src/lib/server/auditor.ts"), /order by to_jsonb\(r\)->>'id', to_jsonb/);
});

test("a hidden window stops the screen-only polls and looks once when it is shown again", () => {
  mock.timers.enable({ apis: ["setInterval"] });
  const target = new EventTarget();
  const doc = Object.assign(target, { hidden: false });
  (globalThis as unknown as { document: unknown }).document = doc;
  let calls = 0;
  const stop = visibleInterval(() => { calls += 1; }, 1000);
  mock.timers.tick(3000);
  assert.equal(calls, 3);
  doc.hidden = true;
  mock.timers.tick(5000);
  assert.equal(calls, 3, "no read while hidden");
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(calls, 4, "one read at once when shown");
  stop();
  mock.timers.tick(5000);
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(calls, 4, "nothing after cleanup");
  mock.timers.reset();
  delete (globalThis as unknown as { document?: unknown }).document;
});

test("the screen-only timer uses it; reminders, session ping and security poll keep their own", () => {
  const shell = read("src/components/app-shell.tsx");
  assert.match(shell, /visibleInterval\(pull, 60_000\)/);
  assert.match(shell, /window\.setInterval\(ping, 25000\)/);
  assert.match(shell, /window\.setInterval\(poll, 15000\)/);
  assert.match(read("src/components/dashboard-alerts.tsx"), /window\.setInterval\(\(\) => \{ void poll\(\); \}, 20000\)/);
});
