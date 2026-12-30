import test from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import type { Sql } from "./db.ts";
import {
  fiscalPeriod,
  fiscalPeriods,
  closingLines,
  carryForwardBridge,
  type FiscalConfig,
} from "./year-end.ts";
import {
  prepareYear,
  closeYear,
  reopenYear,
  yearRevision,
} from "./year-end-engine.ts";
import { postJournalEntry, ensureLiveVoucherColumns } from "./journal.ts";
import { ensureFeatureTables } from "../../desktop/feature-schema.mjs";
import { exportBooksFrom, restoreBooksTables } from "./local-backup.ts";
const cfg: FiscalConfig = {
  enabled: true,
  confirmed: true,
  start_month: 1,
  start_day: 1,
  first_date: "2023-01-01",
  equity_code: "9000",
};
test("calendar: historical years, April financial years, leap end date and initial short period", () => {
  assert.deepEqual(fiscalPeriod("2024-02-29", cfg), {
    start: "2024-01-01",
    end: "2024-12-31",
  });
  assert.deepEqual(fiscalPeriod("2024-02-29", { ...cfg, start_month: 3 }), {
    start: "2023-03-01",
    end: "2024-02-29",
  });
  assert.deepEqual(
    fiscalPeriod("2023-07-01", {
      ...cfg,
      start_month: 4,
      first_date: "2023-06-15",
    }),
    { start: "2023-06-15", end: "2024-03-31" },
  );
  assert.equal(fiscalPeriods(cfg, "2026-10-18").length, 4);
  assert.throws(() => fiscalPeriod("2023-02-29", cfg));
});
test("profit, loss, contra accounts and bridge balance without creating accounts", () => {
  for (const expense of [70, 100, 130]) {
    const balances = [
      { code: "S", name: "Sales", type: "REVENUE", debit: 0, credit: 100 },
      { code: "E", name: "Cost", type: "EXPENSE", debit: expense, credit: 0 },
    ];
    const preview = closingLines(balances, "Q");
    assert.equal(preview.profit, 100 - expense);
    assert.equal(
      preview.lines.reduce((s, l) => s + l.debit - l.credit, 0),
      0,
    );
    const bridge = carryForwardBridge(balances, "Q");
    assert.equal(
      bridge.reduce((s, l) => s + l.adjustment, 0),
      0,
    );
    assert.equal(bridge.find((l) => l.code === "S")?.adjustment, 100);
  }
  assert.equal(
    closingLines(
      [{ code: "R", name: "Contra", type: "REVENUE", debit: 10, credit: 0 }],
      "Q",
    ).lines[0].credit,
    10,
  );
});
// PSQL Phase 3 (Plan v3 phase 3 exit: "year-end tests pass on native as restricted role"): when YEAR_END_NATIVE_CONNS is set
// (tools/phase3/native-parity.py, disposable sandbox only), each books() call uses the next throw-away native database, logged in
// as the restricted runtime role, with the same result shapes as the PGlite engine. Without it the test runs on PGlite as before.
const nativeConns: Record<string, unknown>[] = JSON.parse(process.env.YEAR_END_NATIVE_CONNS || "[]");
async function openEngine(): Promise<{ exec: (t: string) => Promise<unknown>; query: <T>(t: string, p?: unknown[]) => Promise<{ rows: T[] }>; close: () => Promise<void> }> {
  if (!nativeConns.length) return new PGlite() as never;
  const conn = nativeConns.shift();
  const { default: pg } = await import("pg");
  // test-harness module (plain JS, outside the type-checked app): a non-literal specifier keeps tsc from checking it
  const harness: string = "../../tools/phase3/native-books-engine.mjs";
  const { pgliteLikeTypes } = (await import(harness)) as { pgliteLikeTypes: () => unknown };
  const client = new pg.Client({ ...conn, types: pgliteLikeTypes() as never });
  await client.connect();
  await client.query("set TimeZone = 'UTC'");
  return {
    exec: (t: string) => client.query(t),
    query: async <T>(t: string, p: unknown[] = []) => ({ rows: (await client.query(t, p.length ? p : undefined)).rows as T[] }),
    close: () => client.end(),
  };
}
async function books() {
  const db = await openEngine();
  for (const name of readdirSync(new URL("../../migrations/", import.meta.url))
    .filter((n) => /^\d+.*\.sql$/.test(n))
    .sort())
    await db.exec(
      readFileSync(
        new URL("../../migrations/" + name, import.meta.url),
        "utf8",
      ),
    );
  const sql = {
    query: async <T>(text: string, params: unknown[] = []) =>
      JSON.parse(
        JSON.stringify((await db.query<T>(text, params)).rows, (_, v) =>
          typeof v === "bigint" ? Number(v) : v,
        ),
      ),
  } as unknown as Sql;
  await ensureFeatureTables(sql);
  await ensureLiveVoucherColumns(sql);
  await sql.query(
    "insert into settings(id,company_name) values('company','Year end test') on conflict(id) do nothing",
  );
  for (const [code, type] of [
    ["1000", "ASSET"],
    ["10000", "REVENUE"],
    ["12000", "EXPENSE"],
    ["9000", "EQUITY"],
  ])
    await sql.query(
      "insert into accounts(id,code,name,type) values($1,$1,$1,$2) on conflict(code) do nothing",
      [code, type],
    );
  await sql.query(
    "update year_end_config set enabled=true,confirmed=true,first_date='2023-01-01',equity_code='9000' where id='company'",
  );
  return { db, sql };
}
test("real journal close/reopen, historical order, retry, backup failure, period locks and full backup restore", async () => {
  execFileSync(process.execPath, ["scripts/build-server-fns.mjs"], {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    stdio: "pipe",
  });
  const fns = await import(
    new URL("../../server-fns/server-fns.mjs", import.meta.url).href
  );
  const { db, sql } = await books();
  let copy: Awaited<ReturnType<typeof exportBooksFrom>> | null = null;
  const backup = async (file: Awaited<ReturnType<typeof exportBooksFrom>>) => {
    copy = file;
    return "verified-test-backup";
  };
  const g = globalThis as typeof globalThis & {
    __sjmrRequestSql?: () => Sql;
    __sjmrFnHost?: () => unknown;
  };
  g.__sjmrRequestSql = () => sql;
  (sql as Sql & { lanBooks?: boolean }).lanBooks = true;
  g.__sjmrFnHost = () => ({
    yearEndBackup: backup,
    hiSecVerify: async (pin: string) => ({
      ok: pin === "test-pin",
      error: "Wrong Hi-Sec PIN",
    }),
  });
  const report = (
    from: string,
    to: string,
    tbMode = "ledger",
    closeView = "post",
  ) =>
    fns.runRegisteredFn(
      "ledger.financialReport",
      { from, to, tbMode, closeView },
      "superadmin-local",
    );
  try {
    await sql.query(
      "insert into staff_users(id,user_id,name,role,permissions) values('viewer','viewer','Viewer','VIEWER','{}'),('admin','admin','Administrator','ADMIN','{}')",
    );
    await assert.rejects(
      () =>
        fns.runRegisteredFn(
          "year-end.close",
          { start: "2023-01-01", pin: "test-pin" },
          "viewer",
        ),
      /permission/,
    );
    await assert.rejects(
      () =>
        fns.runRegisteredFn(
          "year-end.close",
          { start: "2023-01-01", pin: "wrong" },
          "admin",
        ),
      /Wrong Hi-Sec/,
    );
    await postJournalEntry(sql, {
      date: "2023-05-01",
      sourceType: "Manual",
      lines: [
        { code: "1000", debit: 100 },
        { code: "10000", credit: 100 },
      ],
    });
    await postJournalEntry(sql, {
      date: "2023-06-01",
      sourceType: "Manual",
      lines: [
        { code: "12000", debit: 70 },
        { code: "1000", credit: 70 },
      ],
    });
    await postJournalEntry(sql, {
      date: "2026-01-01",
      sourceType: "Manual",
      lines: [
        { code: "1000", debit: 20 },
        { code: "10000", credit: 20 },
      ],
    });
    await postJournalEntry(sql, {
      date: "2024-07-01",
      sourceType: "Manual",
      lines: [
        { code: "12000", debit: 40 },
        { code: "1000", credit: 40 },
      ],
    });
    const later = JSON.stringify(
      await sql.query("select * from vouchers where voucher_date='2026-01-01'"),
    );
    assert.ok(
      (await prepareYear(sql, "2024-01-01")).errors.some((e) =>
        e.includes("earlier years"),
      ),
    );
    let p = await prepareYear(sql, "2023-01-01");
    assert.deepEqual(p.errors, []);
    assert.equal(p.preview.profit, 30);
    await assert.rejects(
      () =>
        closeYear(
          sql,
          "operator",
          {
            start: p.period.start,
            requestKey: "failed",
            revision: p.revision,
            acknowledged: true,
          },
          async () => {
            throw Error("disk full");
          },
        ),
      /disk full/,
    );
    assert.equal((await sql.query("select * from year_end_runs")).length, 0);
    await assert.rejects(()=>closeYear(sql,"operator",{start:p.period.start,requestKey:"stale-after-backup",revision:p.revision,acknowledged:true},async()=>{
      await postJournalEntry(sql,{date:"2027-01-01",sourceType:"Manual",lines:[{code:"1000",debit:1},{code:"10000",credit:1}]});
      return "verified-stale-backup";
    }),/books or configuration changed/);
    assert.equal((await sql.query("select * from year_end_runs")).length,0);
    p=await prepareYear(sql,"2023-01-01");
    const before = await report("2023-01-01", "2023-12-31");
    assert.equal(before.pl.net, 30);
    const provisional = await report(
      "2026-06-01",
      "2026-12-31",
      "financialYear",
    );
    assert.equal(
      provisional.summary.find((r: { code: string }) => r.code === "10000")
        .closing,
      20,
    );
    assert.equal(
      provisional.fiscal.bridge.reduce(
        (n: number, r: { adjustment: number }) => n + r.adjustment,
        0,
      ),
      0,
    );
    await assert.rejects(
      () => report("2023-01-01", "2024-12-31", "financialYear"),
      /one financial year/,
    );
    const data = {
      start: p.period.start,
      requestKey: "close-2023",
      revision: p.revision,
      acknowledged: true,
    };
    const closed = await closeYear(sql, "operator", data, backup);
    assert.equal(
      (await closeYear(sql, "operator", data, backup)).id,
      closed.id,
    );
    assert.equal((await sql.query("select * from year_end_runs")).length, 1);
    const after = await report("2023-01-01", "2023-12-31");
    assert.equal(after.pl.net, 30);
    assert.equal(
      after.summary.find((r: { code: string }) => r.code === "10000").closing,
      0,
    );
    assert.equal(
      after.balance.assetTotal,
      after.balance.liabTotal + after.balance.equityTotal,
    );
    const pre = await report("2023-01-01", "2023-12-31", "ledger", "pre");
    assert.equal(
      pre.summary.find((r: { code: string }) => r.code === "10000").closing,
      100,
    );
    const drill = await fns.runRegisteredFn(
      "ledger.accountLedger",
      {
        code: "10000",
        from: "2026-06-01",
        to: "2026-12-31",
        tbMode: "financialYear",
      },
      "superadmin-local",
    );
    assert.equal(drill.opening, 20);
    assert.equal(drill.closing, 20);
    const operatingDrill=await fns.runRegisteredFn("ledger.accountLedger",{code:"10000",from:"2023-01-01",to:"2023-12-31",operating:true},"superadmin-local");
    assert.equal(operatingDrill.opening,0);assert.equal(operatingDrill.closing,100);
    const post = await prepareYear(sql, "2023-01-01");
    assert.equal(post.preview.lines.length, 0);
    assert.equal(post.operatingProfit, 30);
    await assert.rejects(
      () =>
        sql.query(
          "insert into vouchers(id,entry_no,voucher_date) values('blocked',999,'2023-01-01')",
        ),
      /closed/,
    );
    await assert.rejects(
      () =>
        sql.query("update voucher_lines set debit=999 where voucher_id=$1", [
          closed.journal_id,
        ]),
      /System closing/,
    );
    await assert.rejects(
      () => sql.query("update accounts set type='EXPENSE' where code='10000'"),
      /closed year/,
    );
    await sql.query(
      "update year_end_config set enabled=false where id='company'",
    );
    await assert.rejects(
      () => sql.query("delete from vouchers where voucher_date='2023-05-01'"),
      /closed/,
    );
    await sql.query(
      "update year_end_config set enabled=true where id='company'",
    );
    const r = await reopenYear(
      sql,
      "operator",
      {
        start: "2023-01-01",
        requestKey: "reopen-2023",
        reason: "Year end correction",
      },
      backup,
    );
    assert.ok(r.journal_id);
    assert.equal((await prepareYear(sql, "2023-01-01")).preview.profit, 30);
    p = await prepareYear(sql, "2023-01-01");
    await closeYear(
      sql,
      "operator",
      {
        start: p.period.start,
        requestKey: "reclose-2023",
        revision: p.revision,
        acknowledged: true,
      },
      backup,
    );
    for (const start of ["2024-01-01", "2025-01-01"]) {
      p = await prepareYear(sql, start);
      const zero = await closeYear(
        sql,
        "operator",
        {
          start,
          requestKey: "close-" + start,
          revision: p.revision,
          acknowledged: true,
        },
        backup,
      );
      if (start === "2025-01-01") assert.equal(zero.journal_id, null);
      else assert.ok(zero.journal_id);
    }
    await assert.rejects(
      () =>
        reopenYear(
          sql,
          "operator",
          {
            start: "2023-01-01",
            requestKey: "bad-order",
            reason: "correction",
          },
          backup,
        ),
      /later closed/,
    );
    assert.equal(
      JSON.stringify(
        await sql.query(
          "select * from vouchers where voucher_date='2026-01-01'",
        ),
      ),
      later,
    );
    const complete = await exportBooksFrom(sql);
    assert.equal(complete.tables.year_end_runs.length, 5);
    await assert.rejects(
      () => restoreBooksTables(sql, complete),
      /new company/,
    );
    // Restore into fresh company with the same schema; then verify actual locks and immutable journal metadata survive.
    const restored = await books();
    try {
      await restoreBooksTables(restored.sql, complete);
      assert.equal(
        (await restored.sql.query("select * from year_end_runs")).length,
        5,
      );
      await assert.rejects(
        () =>
          restored.sql.query(
            "delete from vouchers where voucher_date='2023-05-01'",
          ),
        /closed/,
      );
    } finally {
      await restored.db.close();
    }
    assert.ok(copy);
    assert.ok(Number(await yearRevision(sql)) > 0);
  } finally {
    delete g.__sjmrRequestSql;
    delete g.__sjmrFnHost;
    await db.close();
  }
});
