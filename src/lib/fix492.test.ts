import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { financialStockDetailSql, financialSummarySql } from "./financial-sums.ts";
import { LIVE_VOUCHER_SQL } from "./journal.ts";
import { buildStockWorkings } from "./stock-workings.ts";

const read = (file: string) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");

type Line = { id: string; date: string; source: string; code: string; name: string; debit: number; credit: number; status?: string; legacy?: string };

function fold(lines: Line[], from: string, to: string, pre: boolean, yearStart: string) {
  const closing = (line: Line) => line.source === "YEAR_END_CLOSE" || line.source === "YEAR_END_REOPEN" || line.legacy === "CLOSING";
  const live = lines.filter((line) => (line.status || "POSTED") === "POSTED" && line.date <= to && !(pre && closing(line) && line.date >= yearStart));
  const bucket = () => new Map<string, { debit: number; credit: number }>();
  const asof = bucket();
  const period = bucket();
  const operating = bucket();
  const opening = bucket();
  const prior = bucket();
  const add = (map: Map<string, { debit: number; credit: number }>, code: string, debit: number, credit: number) => {
    const row = map.get(code) || { debit: 0, credit: 0 };
    row.debit += debit;
    row.credit += credit;
    map.set(code, row);
  };
  for (const line of live) {
    add(asof, line.code, line.debit, line.credit);
    if (line.date < from) add(opening, line.code, line.debit, line.credit);
    if (line.date >= from && line.date <= to) {
      add(period, line.code, line.debit, line.credit);
      if (!closing(line)) add(operating, line.code, line.debit, line.credit);
    }
    if (line.date < yearStart) add(prior, line.code, line.debit, line.credit);
  }
  return { asof, period, operating, opening, prior };
}

async function books() {
  const db = new PGlite();
  await db.exec(`
    create table vouchers (
      id text primary key, voucher_date date not null, source_type text not null default '',
      reversed_by text not null default '', reversal_of text not null default '',
      voucher_type text not null default '', status text not null default 'POSTED', journal_kind text not null default ''
    );
    create table voucher_lines (
      id text primary key, voucher_id text not null, account_code text not null, account_name text not null default '',
      debit numeric not null default 0, credit numeric not null default 0
    );
    create table year_end_legacy (journal_id text not null, treatment text not null);
  `);
  const vouchers: Array<[string, string, string, string]> = [
    ["v1", "2025-12-01", "Invoice", "POSTED"],
    ["v2", "2026-02-01", "Purchase", "POSTED"],
    ["v3", "2026-03-01", "Invoice", "POSTED"],
    ["v4", "2026-06-01", "YEAR_END_CLOSE", "POSTED"],
    ["v5", "2026-04-01", "Invoice", "REVERSED"],
    ["v6", "2026-05-01", "Journal", "POSTED"],
  ];
  for (const [id, date, source, status] of vouchers) {
    await db.query("insert into vouchers (id, voucher_date, source_type, status) values ($1, $2, $3, $4)", [id, date, source, status]);
  }
  await db.query("insert into year_end_legacy (journal_id, treatment) values ('v6', 'CLOSING')");
  const lines: Array<[string, string, string, string, number, number]> = [
    ["l1", "v1", "10000", "Sales", 0, 100],
    ["l2", "v1", "4000", "Cash", 100, 0],
    ["l3", "v2", "3000", "Inventory", 50, 0],
    ["l4", "v2", "4000", "Cash", 0, 50],
    ["l5", "v3", "10000", "Sales", 0, 80],
    ["l6", "v3", "4000", "Cash", 80, 0],
    ["l7", "v3", "12000", "Cost of Goods Sold", 30, 0],
    ["l8", "v3", "3000", "Inventory", 0, 30],
    ["l9", "v4", "10000", "Sales", 80, 0],
    ["l10", "v4", "3900", "Equity", 0, 80],
    ["l11", "v5", "10000", "Sales", 0, 999],
    ["l12", "v5", "4000", "Cash", 999, 0],
    ["l13", "v6", "10000", "Sales", 10, 0],
    ["l14", "v6", "3900", "Equity", 0, 10],
  ];
  for (const line of lines) {
    await db.query("insert into voucher_lines (id, voucher_id, account_code, account_name, debit, credit) values ($1, $2, $3, $4, $5, $6)", line);
  }
  return db;
}

const story: Line[] = [
  { id: "v1", date: "2025-12-01", source: "Invoice", code: "10000", name: "Sales", debit: 0, credit: 100 },
  { id: "v1", date: "2025-12-01", source: "Invoice", code: "4000", name: "Cash", debit: 100, credit: 0 },
  { id: "v2", date: "2026-02-01", source: "Purchase", code: "3000", name: "Inventory", debit: 50, credit: 0 },
  { id: "v2", date: "2026-02-01", source: "Purchase", code: "4000", name: "Cash", debit: 0, credit: 50 },
  { id: "v3", date: "2026-03-01", source: "Invoice", code: "10000", name: "Sales", debit: 0, credit: 80 },
  { id: "v3", date: "2026-03-01", source: "Invoice", code: "4000", name: "Cash", debit: 80, credit: 0 },
  { id: "v3", date: "2026-03-01", source: "Invoice", code: "12000", name: "Cost of Goods Sold", debit: 30, credit: 0 },
  { id: "v3", date: "2026-03-01", source: "Invoice", code: "3000", name: "Inventory", debit: 0, credit: 30 },
  { id: "v4", date: "2026-06-01", source: "YEAR_END_CLOSE", code: "10000", name: "Sales", debit: 80, credit: 0 },
  { id: "v4", date: "2026-06-01", source: "YEAR_END_CLOSE", code: "3900", name: "Equity", debit: 0, credit: 80 },
  { id: "v5", date: "2026-04-01", source: "Invoice", code: "10000", name: "Sales", debit: 0, credit: 999, status: "REVERSED" },
  { id: "v5", date: "2026-04-01", source: "Invoice", code: "4000", name: "Cash", debit: 999, credit: 0, status: "REVERSED" },
  { id: "v6", date: "2026-05-01", source: "Journal", code: "10000", name: "Sales", debit: 10, credit: 0, legacy: "CLOSING" },
  { id: "v6", date: "2026-05-01", source: "Journal", code: "3900", name: "Equity", debit: 0, credit: 10, legacy: "CLOSING" },
];

function pair(map: Map<string, { debit: number; credit: number }>, code: string) {
  const row = map.get(code) || { debit: 0, credit: 0 };
  return [row.debit, row.credit];
}

test("financial totals in SQL match adding the same lines, and a reversed voucher stays out", async () => {
  const db = await books();
  const from = "2026-01-01";
  const to = "2026-12-31";
  const yearStart = "2026-01-01";
  const sql = financialSummarySql(LIVE_VOUCHER_SQL);
  const rows = (await db.query<{ code: string; asof_debit: number; asof_credit: number; period_debit: number; period_credit: number; op_debit: number; op_credit: number; open_debit: number; open_credit: number; prior_debit: number; prior_credit: number }>(
    sql,
    [to, from, false, yearStart, yearStart],
  )).rows;
  const expected = fold(story, from, to, false, yearStart);
  const byCode = new Map(rows.map((row) => [row.code, row]));
  for (const code of ["10000", "4000", "3000", "12000", "3900"]) {
    const row = byCode.get(code)!;
    assert.deepEqual([row.asof_debit, row.asof_credit], pair(expected.asof, code), code + " as of");
    assert.deepEqual([row.period_debit, row.period_credit], pair(expected.period, code), code + " period");
    assert.deepEqual([row.op_debit, row.op_credit], pair(expected.operating, code), code + " operating");
    assert.deepEqual([row.open_debit, row.open_credit], pair(expected.opening, code), code + " opening");
    assert.deepEqual([row.prior_debit, row.prior_credit], pair(expected.prior, code), code + " prior");
  }
  assert.equal(byCode.has("missing"), false);
  const sales = byCode.get("10000")!;
  assert.equal(sales.asof_credit, 180, "posted sales only; the reversed 999 is not included");
  assert.equal(sales.op_credit, 80, "year-end and legacy closing are not operating profit");
  const pre = (await db.query<typeof sales>(sql, [to, from, true, yearStart, yearStart])).rows;
  const preSales = pre.find((row) => row.code === "10000")!;
  const preFold = fold(story, from, to, true, yearStart);
  assert.deepEqual([preSales.asof_debit, preSales.asof_credit], pair(preFold.asof, "10000"));
  assert.equal(preSales.asof_debit, 0, "pre-close leaves this year's closing entries out");
  await db.close();
});

test("stock workings load only the inventory vouchers, and the figures match the full list", async () => {
  const db = await books();
  const from = "2026-01-01";
  const to = "2026-12-31";
  const detail = (await db.query<{ journal_id: string; voucher_date: string; source_type: string; account_code: string; account_name: string; debit: number; credit: number }>(
    financialStockDetailSql(LIVE_VOUCHER_SQL),
    [to, from, false, from, ["3000"]],
  )).rows;
  const ids = new Set(detail.map((row) => row.journal_id));
  assert.deepEqual([...ids].sort(), ["v2", "v3"]);
  const workings = buildStockWorkings(
    detail.map((row) => ({ voucherId: row.journal_id, date: String(row.voucher_date), sourceType: row.source_type, code: row.account_code, name: row.account_name, debit: Number(row.debit), credit: Number(row.credit) })),
    new Set(["3000"]),
    new Set(["12000"]),
    from,
    to,
  )!;
  assert.equal(workings.opening, 0);
  assert.equal(workings.purchases, 50);
  assert.equal(workings.closing, 20);
  assert.equal(workings.inCogs, 30);
  await db.close();
});

test("dashboard and business health do not ask for stock lines; the profit screen does only while the switch is on", () => {
  const ledger = read("src/lib/server/ledger.ts");
  const report = ledger.slice(ledger.indexOf("ledger.financialReport"), ledger.indexOf("export const", ledger.indexOf("ledger.financialReport") + 10));
  assert.match(report, /financialSummarySql\(LIVE_VOUCHER_SQL\)/);
  assert.match(report, /data\.stockDetail && inventoryCodes\.size/);
  assert.doesNotMatch(report, /select l\.account_code, l\.account_name, l\.debit/);
  const reports = read("src/routes/_authed/reports.tsx");
  assert.match(reports, /stockDetail: next === "pl" && stockDetailRef\.current/);
  assert.match(reports, /if \(on && queryRef\.current\.tab === "pl"\) void run\("pl"\)/);
  assert.doesNotMatch(read("src/lib/server/dashboard.ts"), /stockDetail:\s*true/);
  assert.doesNotMatch(read("src/lib/server/business-health.ts"), /stockDetail:\s*true/);
});
