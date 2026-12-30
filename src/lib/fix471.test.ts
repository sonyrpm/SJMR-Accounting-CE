// Fix 471: saving settings no longer runs "alter table settings add column if not exists" on every save; each column is
// guaranteed once per open books (onceSchema), so the exclusive lock is not taken again and again.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { ensureSettingsColumn } from "./server/settings-columns.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

function counting(db: PGlite) {
  const seen: string[] = [];
  const sql = {
    query: async (text: string, params?: unknown[]) => {
      seen.push(text);
      return (await db.query(text, params as never[])).rows;
    },
  } as unknown as Sql;
  return { sql, seen };
}

test("Fix 471: a settings column is added once per open books, not on every save", async () => {
  const db = new PGlite();
  try {
    await db.exec("create table settings (id text primary key)");
    await db.exec("insert into settings (id) values ('company')");
    const { sql, seen } = counting(db);
    for (let i = 0; i < 5; i += 1) {
      await ensureSettingsColumn(sql, "alter table settings add column if not exists purchase_edit_lock boolean not null default true");
      await ensureSettingsColumn(sql, "alter table settings add column if not exists website text not null default ''", { soft: true });
    }
    assert.equal(seen.filter((q) => /alter table settings/i.test(q)).length, 2, "one alter per column, whatever the number of saves");
    const cols = (await db.query<{ column_name: string }>("select column_name from information_schema.columns where table_name = 'settings'")).rows.map((r) => r.column_name);
    assert.ok(cols.includes("purchase_edit_lock") && cols.includes("website"), "an install without the columns still gets them");
    // another open books (another connection object) checks its own columns
    const other = counting(db);
    await ensureSettingsColumn(other.sql, "alter table settings add column if not exists purchase_edit_lock boolean not null default true");
    assert.equal(other.seen.length, 1);
  } finally {
    await db.close();
  }
});

test("Fix 471: a failed hard add is tried again on the next save; a soft add never throws", async () => {
  let calls = 0;
  const sql = { query: async () => { calls += 1; throw new Error("locked"); } } as unknown as Sql;
  await assert.rejects(ensureSettingsColumn(sql, "alter table settings add column if not exists allow_typed_lines boolean not null default true"));
  await assert.rejects(ensureSettingsColumn(sql, "alter table settings add column if not exists allow_typed_lines boolean not null default true"));
  assert.equal(calls, 2);
  await ensureSettingsColumn(sql, "alter table settings add column if not exists rc_debit_pair boolean", { soft: true });
  await assert.rejects(ensureSettingsColumn(sql, "update settings set x = 1"), /not a settings column statement/);
});

test("Fix 471: saveSettings has no raw alter of settings left", () => {
  const src = read("src/lib/server/masters.ts");
  assert.doesNotMatch(src, /sql\.query\("alter table settings add column/);
  assert.match(src, /ensureSettingsColumn\(sql, "alter table settings add column if not exists purchase_edit_lock/);
  assert.match(src, /ensureSettingsColumn\(sql, "alter table settings add column if not exists einvoice_receive/);
});
