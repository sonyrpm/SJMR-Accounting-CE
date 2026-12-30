import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import { ensureLiveVoucherColumns, LIVE_VOUCHER_SQL, postJournalEntry, reversePostedJournal } from "./journal.ts";
import { assertJournalYearOpen, canEditLockedTransactions, importedJournalSource, powerJournalAllowed } from "./locked-edit.ts";
import { ensureFeatureTables } from "../../desktop/feature-schema.mjs";

async function books() {
  const db = new PGlite();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url)).filter((n) => /^\d+.*\.sql$/.test(n)).sort())
    await db.exec(readFileSync(new URL("../../migrations/" + name, import.meta.url), "utf8"));
  const sql = {
    query: async <T>(text: string, params: unknown[] = []) =>
      JSON.parse(JSON.stringify((await db.query<T>(text, params)).rows, (_, v) => (typeof v === "bigint" ? Number(v) : v))),
  } as unknown as Sql;
  await ensureFeatureTables(sql);
  await ensureLiveVoucherColumns(sql);
  await sql.query("insert into settings(id,company_name) values('company','Fix 137 test') on conflict(id) do nothing");
  for (const [code, type] of [["2000", "ASSET"], ["1000", "ASSET"], ["9000", "EQUITY"]]) await sql.query("insert into accounts(id,code,name,type) values($1,$1,$1,$2) on conflict(code) do nothing", [code, type]);
  await sql.query("insert into customers(id,customer_code,name,balance) values('c1','CC001','C',0)");
  await sql.query("update year_end_config set enabled=true,confirmed=true,first_date='2023-01-01',equity_code='9000' where id='company'");
  return { db, sql };
}

const post = (sql: Sql, date: string, sourceType: string) =>
  postJournalEntry(sql, {
    date, voucherType: "JOURNAL", refNo: "R1", narration: "x", sourceType, sourceId: "doc1", createdBy: "t",
    lines: [{ code: "2000", debit: 500, credit: 0, partyType: "customer", partyId: "c1", partyName: "C" }, { code: "1000", debit: 0, credit: 500 }],
  });

test("the Developer power: any live journal can be reversed (accounting only), a closed year refuses", async () => {
  const { db, sql } = await books();
  try {
    const balance = async () => Number((await sql.query<{ balance: number }>("select balance from customers where id='c1'"))[0].balance);
    // an imported journal in an open year: reversal gives the customer balance back
    const q = await post(sql, "2026-03-01", "QuickBooks");
    assert.equal(await balance(), 500);
    await reversePostedJournal(sql, q.id);
    assert.equal(await balance(), 0);
    // a journal made by another screen (source Invoice): the document keeps the party balance, the reversal does not move it
    const a = await post(sql, "2026-03-02", "Invoice");
    const before = await balance();
    await reversePostedJournal(sql, a.id);
    assert.equal(await balance(), before);
    const live = await sql.query(`select v.id from vouchers v where ${LIVE_VOUCHER_SQL}`);
    assert.equal(live.length, 0);
    // a QuickBooks journal in a year that is then closed: cannot be reversed
    const b = await post(sql, "2025-06-01", "QuickBooks");
    await sql.query("insert into year_end_periods(id,start_date,end_date,status,revision,close_id) values('2025-01-01','2025-01-01','2025-12-31','CLOSED',1,'c')");
    await assert.rejects(assertJournalYearOpen(sql, "2025-06-01"), /Financial year starting 2025-01-01 is closed/);
    await assertJournalYearOpen(sql, "2026-03-01");
    // the books themselves also refuse (the error text can be hidden by the line-insert fallbacks)
    await assert.rejects(reversePostedJournal(sql, b.id));
  } finally {
    await db.close();
  }
});

test("rules: Developer only for the power, QuickBooks is an imported source, Admin keeps its switch", () => {
  assert.equal(powerJournalAllowed("SUPERADMIN"), true);
  assert.equal(powerJournalAllowed("ADMIN"), false);
  assert.equal(powerJournalAllowed("ACCOUNTANT"), false);
  assert.equal(importedJournalSource("QuickBooks"), true);
  assert.equal(importedJournalSource("Invoice"), false);
  assert.equal(canEditLockedTransactions("ADMIN", { admin_locked_edit_enabled: false }), false);
});

test("wiring: server list / detail / save / delete and the journal screen", () => {
  const ledger = readFileSync(new URL("./server/ledger.ts", import.meta.url), "utf8");
  assert.match(ledger, /deletable: adminAllowed && !reversed && !isReversal && \(power/);
  assert.match(ledger, /powerJournalAllowed\(staff\.role\)/);
  assert.match(ledger, /const power = powerJournalAllowed\(staff\.role\)/);
  assert.match(ledger, /journal deleted; the source document was not changed/);
  assert.equal(ledger.split("assertJournalYearOpen(sql").length - 1, 3);
  assert.match(ledger, /isDocumentSource\(replacementSource\) \? "" : l\.partyId/);
  const screen = readFileSync(new URL("../routes/_authed/journals.tsx", import.meta.url), "utf8");
  assert.match(screen, /label: "Edit journal lines"/);
  assert.match(screen, /v\.deletable \?\? !v\.locked/);
});
