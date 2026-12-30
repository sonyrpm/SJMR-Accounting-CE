// Fix 925: whole tables in parts (one statement), and long reports that draw their rows as they are needed.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { joinTableParts, PART_ROWS, tablePartsSql, type TablePart } from "./table-parts.ts";

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

test("parts give the same rows, order and values as one whole jsonb value (real database)", async () => {
  const db = new PGlite();
  await db.exec("create table a (id text primary key, amount numeric, note text); create table b (id text primary key); create table c (id text primary key, n int)");
  await db.exec("insert into a select 'r' || lpad(g::text, 6, '0'), g / 3.0, case when g % 5 = 0 then null else 'x' || g end from generate_series(1, 4500) g; insert into c select g::text, g from generate_series(1, 2000) g");
  const from = { a: "select id, amount, note from a", b: "select id from b", c: "select id, n from c where n > 0" } as Record<string, string>;
  const names = Object.keys(from);
  const parts = (await db.query<TablePart>(names.map((n) => tablePartsSql(n, from[n], "r.id")).join(" union all "))).rows;
  assert.deepEqual(parts.map((p) => `${p.table_name}${p.part}:${p.data.length}`).sort(), ["a0:2000", "a1:2000", "a2:500", "c0:2000"]);
  const whole = (await db.query<{ s: Record<string, unknown[]> }>(`select jsonb_build_object(${names.map((n) => `'${n}', (select coalesce(jsonb_agg(to_jsonb(r) order by r.id), '[]'::jsonb) from (${from[n]}) r)`).join(", ")}) as s`)).rows[0].s;
  const joined = joinTableParts([...parts].reverse(), names);
  assert.deepEqual(joined, whole); assert.deepEqual(joined.b, []);
  await db.close();
});

test("a part that is missing, repeated or of another table is never a silent short table", () => {
  const row = (table_name: string, part: number): TablePart => ({ table_name, part, data: [{ id: part }] });
  assert.throws(() => joinTableParts([row("a", 0), row("a", 2)], ["a"]), /a could not be read completely/);
  assert.throws(() => joinTableParts([row("a", 0), row("a", 0)], ["a"]), /completely/); assert.throws(() => joinTableParts([row("x", 0)], ["a"]), /completely/);
  assert.throws(() => tablePartsSql("a; drop table b", "select 1", "r.id"), /not a books table/); assert.equal(PART_ROWS, 2000);
});

test("the audit stays one statement and every long report uses the limited rows", () => {
  const audit = read("src/lib/server/auditor.ts");
  assert.doesNotMatch(audit, /jsonb_build_object\(\$\{/); assert.match(audit, /current_timestamp::text as generated_at", \.\.\.fields\.map/, "also right when a user may see no section"); assert.match(audit, /joinTableParts\(/);
  for (const [file, n] of [["stock-report-panel", 1], ["due-report-panel", 1], ["books-report-panel", 3], ["ageing-report-panel", 1], ["analysis-report-panel", 1], ["vat201-view", 3], ["statement-panel", 2]] as const)
    assert.equal((read(`src/components/${file}.tsx`).match(/<LongRows /g) || []).length, n, file);
  assert.equal((read("src/routes/_authed/reports.tsx").match(/<LongRows /g) || []).length, 3); assert.match(read("src/components/due-report-panel.tsx"), /<LongBlocks rows=\{data\.groups\}/);
});
