// Fix 706: the due lists leave out, in SQL, documents whose balance rounds to zero. groupDueReport would drop those anyway
// without counting them, so the report, totals and counts stay the same. Checked on a real PGlite database at 0 to 4 decimals.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";

const due = readFileSync("src/lib/server/due-reports.ts", "utf8");
const report = readFileSync("src/lib/due-report.ts", "utf8");

test("both due lists and their due dates use the same small-balance filter; the JS filter is unchanged", () => {
  assert.match(due, /Fix 706/);
  assert.match(due, /where i\.status not in \('CANCELLED', 'DRAFT', 'VOID', 'REVERSED'\) and abs\(coalesce\(i\.balance, 0\)\) > 0\.004/);
  assert.match(due, /where p\.status not in \('CANCELLED', 'DRAFT', 'VOID', 'REVERSED'\) and abs\(coalesce\(p\.balance, 0\)\) > 0\.004/);
  assert.match(due, /where due_date is not null and \$\{OPEN_WITH_BALANCE\}/);
  assert.match(report, /if \(row\.outstanding < -0\.009\) \{\n\s*discrepancyCount \+= 1;\n\s*continue;\n\s*\}\n\s*if \(row\.outstanding <= 0\.009\) continue;/);
});

test("every document left out would have been dropped without being counted, at any currency precision", async () => {
  const db = new PGlite();
  await db.exec(`create table invoices (id text primary key, status text, balance double precision);
    insert into invoices select 'i'||g, (array['UNPAID','PAID','PARTIAL','CANCELLED'])[1 + g % 4], b from generate_series(1, 1) g,
      unnest(array[0, 0.001, 0.004, 0.0041, 0.0049, 0.005, 0.0051, 0.009, 0.0095, 0.01, -0.004, -0.0049, -0.005, -0.0095, -0.01, -0.5, 0.5, 420, null]::float8[]) with ordinality as u(b, n);`.replace("'i'||g", "'i'||n"));
  const old = (await db.query("select id, balance from invoices where status not in ('CANCELLED', 'DRAFT', 'VOID', 'REVERSED')")).rows;
  const kept = new Set((await db.query("select id from invoices where status not in ('CANCELLED', 'DRAFT', 'VOID', 'REVERSED') and abs(coalesce(balance, 0)) > 0.004")).rows.map((r) => r.id));
  const roundHalfAway = (v, f) => Math.sign(v) * Math.round(Math.abs(v) * f + 1e-9) / f;
  const left = old.filter((r) => !kept.has(r.id));
  assert.ok(left.length >= 4);
  for (const decimals of [0, 1, 2, 3, 4]) {
    for (const r of left) {
      const shown = roundHalfAway(Number(r.balance ?? 0), 10 ** decimals);
      assert.ok(shown >= -0.009 && shown <= 0.009, `${r.balance} at ${decimals} decimals would have been shown or counted`);
    }
  }
  await db.close();
});
