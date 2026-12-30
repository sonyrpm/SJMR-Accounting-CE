import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { scanTokens } from "./bill-scan.ts";
import {
  ANALYZE_MIN_ROWS,
  PICKER_LIMIT,
  SCAN_CANDIDATE_CAP,
  backupMayRun,
  capScanRows,
  mergeById,
  normTyped,
  pickerLoadIds,
  pickerMatchSql,
  pickerRankSql,
  scanSearchSql,
  stockReportReads,
  typedStockWhere,
} from "./perf-guard.ts";

const read = (file: string) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");

test("a timed backup waits while the window is in use, then runs after five minutes", () => {
  const now = 1_000_000;
  assert.deepEqual(backupMayRun({ now, lastInputAt: 0, deferredSince: null }), { run: true, deferredSince: null });
  const wait = backupMayRun({ now, lastInputAt: now - 1000, deferredSince: null });
  assert.equal(wait.run, false);
  assert.equal(wait.deferredSince, now);
  assert.equal(backupMayRun({ now: now + 20_000, lastInputAt: now - 1000, deferredSince: now }).run, true);
  assert.equal(backupMayRun({ now: now + 5 * 60 * 1000, lastInputAt: now, deferredSince: now }).run, true);
});

test("stock reports skip movement reads they do not use, and a ledger reads one item", () => {
  assert.equal(stockReportReads("low", "FIFO", "").moves, "none");
  assert.equal(stockReportReads("reconcile", "MOVING_AVERAGE", "").values, false);
  assert.equal(stockReportReads("layers", "FIFO", "").purchases, false);
  assert.equal(stockReportReads("ledger", "FIFO", "").moves, "none");
  assert.equal(stockReportReads("ledger", "FIFO", "item-1").moves, "item");
  assert.equal(stockReportReads("summary", "FIFO", "").moves, "all");
  assert.equal(PICKER_LIMIT, 50);
  assert.equal(ANALYZE_MIN_ROWS, 1000);
});

test("picker results keep items already on the document", () => {
  assert.deepEqual(mergeById([{ id: "a", name: "Old" }], [{ id: "a", name: "New" }, { id: "b", name: "Bee" }]), [
    { id: "a", name: "New" },
    { id: "b", name: "Bee" },
  ]);
});

test("an open invoice loads its lines and recent items, not the whole catalog", () => {
  const ids = Array.from({ length: 90 }, (_, i) => `b${i}`);
  const loaded = pickerLoadIds(["line-1", "line-1", ""], ids);
  assert.equal(loaded[0], "line-1");
  assert.equal(loaded.length, 81);
  assert.equal(loaded.filter((id) => id === "line-1").length, 1);
  const large = Array.from({ length: 250 }, (_, i) => `line-${i}`);
  assert.deepEqual(pickerLoadIds(large, []), large, "every saved line remains available when reopening a large document");
  const invoice = read("src/components/invoice-form.tsx");
  const purchase = read("src/components/purchase-form.tsx");
  assert.match(invoice, /picker: true, ids/);
  assert.match(invoice, /picker: true, typed: pending\.slice/);
  assert.doesNotMatch(invoice, /listItems\(\{ data: \{ type: "SALE" \} \}\)/);
  assert.match(purchase, /picker: true, q, scan: true/);
  assert.doesNotMatch(purchase, /listItems\(\{ data: \{ type: "PURCHASE" \} \}\)/);
  assert.match(read("src/components/stock-report-panel.tsx"), /picker: true, q: query/);
  assert.doesNotMatch(read("src/components/stock-report-panel.tsx"), /queryKey: \["stock-items"\]/);
});

test("catalog search ranks an exact code first and stays within 50 rows", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create table items (
      id text primary key, code text, name text, sales_description text, purchase_description text,
      is_service boolean, item_kind text, item_type text
    )`);
    for (let i = 0; i < 60; i++) {
      await db.query("insert into items values ($1,$2,$3,'','',false,'INVENTORY','BOTH')", [`id-${i}`, `ZX9-${i}`, `ZX9 part ${i}`]);
    }
    await db.query("insert into items values ('exact','ZX9','Zebra part','','',false,'INVENTORY','BOTH')");
    const q = "ZX9";
    const rows = (await db.query<{ code: string }>(
      `select code from items i where ${pickerMatchSql("i")} order by ${pickerRankSql("i")}, i.name limit ${PICKER_LIMIT}`,
      [`%${q}%`, q],
    )).rows;
    assert.equal(rows[0]?.code, "ZX9");
    assert.equal(rows.length, PICKER_LIMIT);
  } finally {
    await db.close();
  }
});

test("a typed description still finds the stock item it names, without listing services", async () => {
  const db = new PGlite();
  try {
    await db.exec("create table items (id text primary key, code text, name text, is_service boolean, item_kind text)");
    await db.exec(`insert into items values
      ('1','BOLT','Copper pipe',false,'INVENTORY'),
      ('2','SRV','Copper pipe',true,'SERVICE'),
      ('3','NOTE','Free text service',false,'EXPENSE')`);
    const typed = [normTyped("Please supply Copper pipe today")];
    const long = typed.filter((text) => text.length >= 4);
    const rows = (await db.query<{ id: string }>(
      `select id from items i where ${typedStockWhere("i")} order by i.name`,
      [typed, long],
    )).rows;
    assert.deepEqual(rows.map((row) => row.id), ["1"]);
  } finally {
    await db.close();
  }
});

test("a scanned bill keeps a contained item name, and a huge hit list does not invent a unique match", () => {
  const tokens = [...new Set(scanTokens("Copper pipe 15mm"))].filter((token) => token.length >= 3).slice(0, 8);
  const scan = scanSearchSql("Copper pipe 15mm", tokens);
  assert.match(scan.where, /lower\(i\.name\) = lower\(\$1\)/);
  assert.ok(scan.params.length > 1);
  const small = capScanRows(
    [{ name: "Copper pipe", code: "CP" }, { name: "Washer", code: "W" }],
    "Copper pipe 15mm",
  );
  assert.equal(small.length, 2);
  const many = Array.from({ length: SCAN_CANDIDATE_CAP + 1 }, (_, i) => ({ name: `Other ${i}`, code: `O${i}` }));
  many.push({ name: "Copper pipe 15mm", code: "CP15" });
  const exact = capScanRows(many, "Copper pipe 15mm");
  assert.deepEqual(exact.map((row) => row.code), ["CP15"]);
});

test("restore statistics, backup deferral, inbox batching and stock reads are wired", () => {
  assert.match(read("src/lib/item-catalog-seed.ts"), /onceSchema\(sql, "item-catalog"/);
  assert.match(read("src/lib/local-backup.ts"), /ANALYZE_MIN_ROWS/);
  assert.match(read("src/lib/local-backup.ts"), /analyze \$\{table\}/);
  assert.match(read("src/lib/db-manage.ts"), /backupMayRun/);
  assert.match(read("src/lib/server/einvoice-inbox.ts"), /billsForRows/);
  assert.doesNotMatch(read("src/lib/server/einvoice-inbox.ts"), /await billOf\(/);
  assert.match(read("src/lib/server/stock-reports.ts"), /stockReportReads/);
  assert.match(read("src/lib/server/masters.ts"), /picker: d\?\.picker === true/);
  assert.match(read("src/lib/server/item-units.ts"), /item_id = any\(\$1::text\[\]\)/);
});

test("the invoice checks typed descriptions beyond the first forty lines", async () => {
  const ts = await import("typescript");
  const vm = await import("node:vm");
  const { typedLikeStockItems, typedLineWarning } = await import("./typed-lines.ts");
  const source = read("src/components/invoice-form.tsx");
  const start = source.indexOf('if (kind === "invoice" && !skipTyped)');
  const block = source.slice(start, source.indexOf('if (kind === "invoice" && !skipStock)', start));
  const descriptions = [...Array.from({ length: 40 }, (_, i) => `Delivery service ${i}`), "Late stock item"];
  const batches: number[] = [];
  let warning = "";
  const context = vm.createContext({
    kind: "invoice", skipTyped: false, itemsCat: [],
    form: { items: descriptions.map(description => ({ description })) },
    listItems: async ({ data }: { data: { typed: string[] } }) => {
      batches.push(data.typed.length);
      return data.typed.includes("Late stock item") ? [{ id: "late", name: "Late stock item", is_service: false }] : [];
    },
    mergeById, typedLikeStockItems, typedLineWarning,
    savingRef: { current: true }, setSaving() {},
    setTypedWarn: (value: string) => { warning = value; },
  });
  const code = ts.transpileModule(`(async () => { ${block} })()`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  await vm.runInContext(code, context);
  assert.deepEqual(batches, [40, 1]);
  assert.match(warning, /Late stock item/);
});
