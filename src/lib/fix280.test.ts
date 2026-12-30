// Fix 280: a journal is saved completely or not at all, also when the caller opened no transaction (fixed asset opening / depreciation).
// Before: the voucher header was committed first and the lines were written one by one; a break on the credit line left Dr 100 / Cr 0.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { postJournalEntry } from "./journal.ts";
import { withTx } from "./app-db.ts";
import { seedCoa } from "./ensure-auth.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

async function books(breakCreditLine: boolean) {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort()) await db.exec(read("migrations/" + name));
  const sql = {
    query: async <T>(text: string, params: unknown[] = []) => {
      if (breakCreditLine && /insert into voucher_lines/.test(text) && Number(params[6]) > 0) throw new Error("simulated: connection lost");
      return JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows, (_, v) => (typeof v === "bigint" ? Number(v) : v)));
    },
  } as unknown as Sql;
  await db.exec("insert into settings (id, company_name) values ('company','T') on conflict do nothing");
  await seedCoa(sql);
  const codes = (await db.query<{ code: string }>("select code from accounts where code not in ('2000','5000') order by code limit 2")).rows.map((r) => r.code);
  const entry = { date: "2026-11-01", sourceType: "Audit", sourceId: "x", narration: "t", lines: [{ code: codes[0], debit: 100 }, { code: codes[1], credit: 100 }] };
  const counts = async () => {
    const v = (await db.query<{ n: number }>("select count(*)::int as n from vouchers")).rows[0].n;
    const l = (await db.query<{ n: number; d: number; c: number }>("select count(*)::int as n, coalesce(sum(debit),0)::float as d, coalesce(sum(credit),0)::float as c from voucher_lines")).rows[0];
    return { vouchers: v, lines: l.n, debit: l.d, credit: l.c };
  };
  return { db, sql, entry, counts };
}

test("called on its own, a break on the credit line leaves no voucher and no line", async () => {
  const { db, sql, entry, counts } = await books(true);
  try {
    await assert.rejects(postJournalEntry(sql, entry as never), /connection lost/);
    assert.deepEqual(await counts(), { vouchers: 0, lines: 0, debit: 0, credit: 0 });
  } finally {
    await db.close();
  }
});

test("called on its own, a good journal is saved whole and balanced; inside a save it joins that save's transaction", async () => {
  const { db, sql, entry, counts } = await books(false);
  try {
    const posted = await postJournalEntry(sql, entry as never);
    assert.ok(posted.id);
    assert.deepEqual(await counts(), { vouchers: 1, lines: 2, debit: 100, credit: 100 });
    // inside a larger save: a later failure of that save takes the journal with it
    await assert.rejects(withTx(sql, async () => {
      await postJournalEntry(sql, { ...entry, sourceId: "y" } as never);
      throw new Error("the document save failed after the journal");
    }), /document save failed/);
    assert.deepEqual(await counts(), { vouchers: 1, lines: 2, debit: 100, credit: 100 });
    // and a second journal after that still works (the connection is not left in a broken transaction)
    await postJournalEntry(sql, { ...entry, sourceId: "z" } as never);
    assert.equal((await counts()).vouchers, 2);
  } finally {
    await db.close();
  }
});

test("wiring: one public door, and it asks the database for a transaction", () => {
  const src = read("src/lib/journal.ts");
  assert.match(src, /export async function postJournalEntry\(sql: Sql, opts: Parameters<typeof postJournalEntryRows>\[1\]\) \{\n {2}const mode = await beginSavepoint\(sql, "sp_journal_whole"\);/);
  assert.match(src, /await rollbackSavepoint\(sql, "sp_journal_whole", mode\);\n {4}throw err;/);
  assert.doesNotMatch(src, /export async function postJournalEntryRows/);
});
