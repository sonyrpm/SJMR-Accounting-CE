import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("a QuickBooks journal against a customer or vendor shows in the statement lines (Fix 134)", async () => {
  const db = new PGlite();
  for (const name of readdirSync(join(ROOT, "migrations")).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(readFileSync(join(ROOT, "migrations", name), "utf8"));
  let n = 0;
  const mk = async (id: string, src: string, date: string, lines: [string, string, number, number, string][]) => {
    await db.query("insert into vouchers (id, entry_no, voucher_date, source_type, source_id, narration, ref_no) values ($1,$4,$2,$3,$1,'x',$1)", [id, date, src, ++n]);
    for (const [i, [acc, party, d, c, pid]] of lines.entries()) {
      await db.query("insert into voucher_lines (id, voucher_id, account_code, account_name, debit, credit, party_type, party_id) values ($1,$2,$3,$3,$4,$5,$6,$7)", [`${id}-${i}`, id, acc, d, c, party || null, pid || null]);
    }
  };
  await mk("qb1", "QuickBooks", "2025-01-05", [["1000", "", 1000, 0, ""], ["2000", "customer", 0, 1000, "c1"]]);
  await mk("qb2", "QuickBooks", "2025-02-05", [["5000", "supplier", 400, 0, "s1"], ["1000", "", 0, 400, ""]]);
  await mk("inv1", "Invoice", "2025-01-01", [["2000", "customer", 5000, 0, "c1"]]);
  // the very filter the statement uses (both copies in ledger.ts), run on the books
  const src = readFileSync(join(ROOT, "src/lib/server/ledger.ts"), "utf8");
  const filters = [...src.matchAll(/and \((coalesce\(btrim\(v\.source_type\), ''\) = '' or v\.source_type in \([^)]*\))\)/g)].map((m) => m[1]);
  assert.equal(filters.length, 2);
  for (const f of filters) {
    const q = () => `select v.id from voucher_lines l join vouchers v on v.id = l.voucher_id where l.party_id = $1 and (${f}) order by v.id`;
    assert.deepEqual((await db.query<{ id: string }>(q(), ["c1"])).rows.map((r) => r.id), ["qb1"]);
    assert.deepEqual((await db.query<{ id: string }>(q(), ["s1"])).rows.map((r) => r.id), ["qb2"]);
  }
});
