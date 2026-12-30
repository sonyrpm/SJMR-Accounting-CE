// Fix 230: Business Health report. Pure rules (periods, age bands, working capital, findings) and the wiring.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_THRESHOLDS, ageBands, buildFindings, buildOutlook, daysBetween, marginOf, periodRange, previousRange, tileStatus, trendMonths, verdictOf, workingCapital,
  type HealthFigures,
} from "./business-health.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("period ranges and the period to compare with", () => {
  const fy = { from: "2026-01-01", to: "2026-12-31" };
  assert.deepEqual(periodRange("mtd", "2026-10-28", fy), { from: "2026-10-01", to: "2026-10-28" });
  assert.deepEqual(periodRange("lastMonth", "2026-10-28", fy), { from: "2026-09-01", to: "2026-09-30" });
  assert.deepEqual(periodRange("quarter", "2026-10-28", fy), { from: "2026-10-01", to: "2026-10-28" });
  assert.deepEqual(periodRange("year", "2026-10-28", fy), { from: "2026-01-01", to: "2026-10-28" });
  assert.deepEqual(periodRange("custom", "2026-10-28", fy, { from: "2026-03-05", to: "2026-04-10" }), { from: "2026-03-05", to: "2026-04-10" });
  assert.deepEqual(periodRange("custom", "2026-10-28", fy, { from: "2026-05-01", to: "2026-04-10" }), { from: "2026-10-01", to: "2026-10-28" }, "a backwards custom range falls back to the month");
  // month to date -> the same days of the month before; the day is capped where the month is shorter
  assert.deepEqual(previousRange("2026-10-01", "2026-10-28"), { from: "2026-09-01", to: "2026-09-28" });
  assert.deepEqual(previousRange("2026-03-01", "2026-03-31"), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(previousRange("2026-03-01", "2026-03-30"), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(previousRange("2026-09-01", "2026-09-30"), { from: "2026-08-01", to: "2026-08-31" });
  // quarter and year go back by their own length in months
  assert.deepEqual(previousRange("2026-07-01", "2026-09-30"), { from: "2026-04-01", to: "2026-06-30" });
  assert.deepEqual(previousRange("2026-01-01", "2026-12-31"), { from: "2025-01-01", to: "2025-12-31" });
  assert.deepEqual(previousRange("2026-01-01", "2026-10-28"), { from: "2025-01-01", to: "2025-10-28" }, "year to date compares the same days of last year");
  assert.deepEqual(previousRange("2026-04-01", "2026-10-28"), { from: "2025-04-01", to: "2025-10-28" });
  // anything else goes back by its own length
  assert.deepEqual(previousRange("2026-03-05", "2026-03-14"), { from: "2026-02-23", to: "2026-03-04" });
  assert.equal(daysBetween("2026-10-01", "2026-10-28"), 27);
});

test("six months of trend end with the month of the end date", () => {
  const m = trendMonths("2026-10-28", 6);
  assert.equal(m.length, 6);
  assert.deepEqual(m.map((x) => x.key), ["2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10"]);
  assert.equal(m[0].from, "2026-05-01");
  assert.equal(m[0].to, "2026-05-31");
  assert.equal(m[5].to, "2026-10-28", "the last month stops at the end date");
  assert.equal(m[5].label, "Oct*");
  assert.equal(trendMonths("2026-10-31", 2)[1].label, "Oct", "a whole month has no star");
  assert.equal(trendMonths("2026-02-10", 3)[0].from, "2025-12-01");
});

test("age bands count from the document date and rank the parties", () => {
  const docs = [
    { date: "2026-10-20", outstanding: 100, partyId: "a", partyName: "A" },
    { date: "2026-09-20", outstanding: 50, partyId: "b", partyName: "B" },
    { date: "2026-08-15", outstanding: 70, partyId: "b", partyName: "B" },
    { date: "2026-07-01", outstanding: 30, partyId: "c", partyName: "C" },
    { date: "2026-01-01", outstanding: 10, partyId: "d", partyName: "D" },
    { date: "2026-10-01", outstanding: 0, partyId: "z", partyName: "Settled" },
  ];
  const a = ageBands(docs, "2026-10-28", { topN: 2 });
  assert.equal(a.total, 260);
  assert.deepEqual(a.bands.map((b) => b.amount), [100, 50, 70, 40]);
  assert.equal(a.overdue, 160);
  assert.equal(a.overdueCount, 4);
  assert.equal(a.overduePct, 61.5);
  assert.equal(a.oldest, 40);
  assert.deepEqual(a.top.map((t) => [t.partyId, t.amount, t.oldestDays]), [["b", 120, 74], ["c", 30, 119]]);
  assert.deepEqual(a.others, { count: 1, amount: 10 });
  assert.equal(a.docCount, 5, "a settled document is not counted");
  const byBalance = ageBands(docs, "2026-10-28", { topN: 1, topBy: "balance" });
  assert.equal(byBalance.top[0].partyId, "b");
  const empty = ageBands([], "2026-10-28");
  assert.equal(empty.total, 0);
  assert.equal(empty.overduePct, 0);
});

test("working capital days, ratio and cash cover", () => {
  const w = workingCapital({ receivables: 158000, payables: 72000, inventory: 76000, sales: 458000, purchases: 330000, cogs: 320000, costs: 480000, windowDays: 90, cash: 118000, currentAssets: 352000, currentLiabilities: 146000 });
  assert.equal(w.dso, 31);
  assert.equal(w.dpo, 19.6);
  assert.equal(w.dio, 21.4);
  assert.equal(w.currentRatio, 2.4);
  assert.equal(w.cashCoverDays, 22);
  assert.equal(w.gap, 11.4);
  assert.equal(w.ccc, 32.8);
  const none = workingCapital({ receivables: 0, payables: 0, inventory: 0, sales: 0, purchases: 0, cogs: 0, costs: 0, windowDays: 90, cash: 5, currentAssets: 5, currentLiabilities: 0 });
  assert.deepEqual(none, { dso: null, dpo: null, dio: null, ccc: null, currentRatio: null, cashCoverDays: null, gap: null }, "no sales or cost: not worked out, never zero");
});

function figures(over: Partial<HealthFigures> = {}): HealthFigures {
  const receivables = ageBands([
    { date: "2026-10-20", outstanding: 100000, partyId: "x", partyName: "X" },
    { date: "2026-08-01", outstanding: 32600, partyId: "a", partyName: "Al Noor" },
    { date: "2026-09-01", outstanding: 21400, partyId: "b", partyName: "Gulf Star" },
  ], "2026-10-28");
  return {
    netSales: 168000, prevNetSales: 150000, cogs: 117600, prevCogs: 102000, grossMargin: 30, prevGrossMargin: 32, netProfit: 18400, prevNetProfit: 17100,
    cash: 118000, receivables, payables: ageBands([], "2026-10-28"), inventory: 76000, slowStockValue: 14000, slowStockItems: 8, provisionalItems: 2, negativeStockItems: 0,
    unscheduledBills: 17, unscheduledBillsAmount: 72000,
    wc: workingCapital({ receivables: receivables.total, payables: 72000, inventory: 76000, sales: 458000, purchases: 330000, cogs: 320000, costs: 480000, windowDays: 90, cash: 118000, currentAssets: 352000, currentLiabilities: 146000 }),
    tbDifference: 0, auditorErrors: null, ...over,
  };
}

test("findings come from fixed rules and carry their numbers", () => {
  const f = figures();
  const list = buildFindings(f, DEFAULT_THRESHOLDS, { amount: (n) => n.toLocaleString("en-US") });
  const ids = list.map((x) => x.id);
  assert.ok(ids.includes("margin_fell"));
  assert.ok(ids.includes("receivables_overdue"));
  assert.ok(ids.includes("slow_stock"));
  assert.ok(ids.includes("provisional_cost"));
  assert.ok(ids.includes("books_ok"));
  assert.ok(!ids.includes("unscheduled_bills"), "open bills are only a finding when they are more than the cash");
  const margin = list.find((x) => x.id === "margin_fell")!;
  assert.match(margin.title, /Margin fell while sales grew/);
  assert.match(margin.text, /32\.0% to 30\.0%/);
  assert.match(margin.text, /Cost of sales rose 15\.3%/);
  assert.ok(margin.evidence.includes("Margin −2 pts"));
  const rec = list.find((x) => x.id === "receivables_overdue")!;
  assert.match(rec.title, /^26% of receivables|^3\d% of receivables|^\d+% of receivables/);
  // worst first: problems, then watch, then review, then ok
  const rank = { bad: 0, warn: 1, info: 2, ok: 3 };
  assert.deepEqual(list.map((x) => rank[x.level]), [...list.map((x) => rank[x.level])].sort((a, b) => a - b));
  // a book that does not balance is a problem and comes first
  const bad = buildFindings(figures({ tbDifference: 12.5 }));
  assert.equal(bad[0].id, "tb_diff");
  assert.equal(bad[0].level, "bad");
  assert.ok(!bad.some((x) => x.id === "books_ok" && x.level === "ok" && x.title === "Books are in good order"));
  // nothing wrong: one calm line, never silence
  const calm = buildFindings(figures({ grossMargin: 32, prevGrossMargin: 32, receivables: ageBands([{ date: "2026-10-20", outstanding: 1000, partyId: "x", partyName: "X" }], "2026-10-28"), slowStockValue: 0, slowStockItems: 0, provisionalItems: 0, wc: { ...figures().wc, gap: 2 }, prevNetSales: 168000, prevNetProfit: 18400 }));
  assert.deepEqual(calm.map((x) => x.id), ["books_ok"]);
  assert.equal(calm[0].title, "Nothing needs attention");
  // a loss
  assert.equal(buildFindings(figures({ netProfit: -500 }))[0].id, "loss");
  // missing data is "not worked out", not a healthy result: no margin finding without a previous margin
  assert.ok(!buildFindings(figures({ prevGrossMargin: null, prevNetSales: null, prevNetProfit: null })).some((x) => x.id === "margin_fell"));
  // open bills above the cash
  assert.ok(buildFindings(figures({ cash: 20000 })).some((x) => x.id === "unscheduled_bills"));
});

test("the verdict reads from the same figures", () => {
  const f = figures();
  const list = buildFindings(f);
  const v = verdictOf(f, list);
  assert.equal(v.level, "warn");
  assert.equal(v.headline, "Sales are growing, but profit and collections are not keeping pace.");
  assert.match(v.text, /Sales are up 12%/);
  assert.match(v.text, /gross margin fell 2 points/);
  assert.ok(v.watch >= 3);
  const bad = verdictOf(figures({ tbDifference: 5 }), buildFindings(figures({ tbDifference: 5 })));
  assert.equal(bad.level, "bad");
});

test("the next 30 days uses only recorded cheques", () => {
  const o = buildOutlook(
    "2026-10-28",
    118000,
    [{ date: "2026-10-30", amount: 8500, party: "A" }, { date: "2026-11-05", amount: 15200, party: "B" }, { date: "2026-11-14", amount: 9300, party: "C" }, { date: "2026-12-30", amount: 999, party: "late" }, { date: "2026-10-01", amount: 5, party: "past" }],
    [{ date: "2026-11-10", amount: 12000, party: "D" }, { date: "2026-11-20", amount: 9000, party: "E" }],
    { count: 17, amount: 72000 },
    54000,
  );
  assert.equal(o.to, "2026-11-27");
  assert.equal(o.payableTotal, 33000);
  assert.equal(o.receivableTotal, 21000);
  assert.equal(o.position, 106000);
  assert.equal(o.ifAllBillsPaid, 46000);
  assert.deepEqual(o.payable.map((x) => x.party), ["A", "B", "C"], "outside the 30 days is left out, in date order");
});

test("margins and tile status", () => {
  assert.equal(marginOf(168000, 50400), 30);
  assert.equal(marginOf(0, 0), null);
  const f = figures();
  assert.equal(tileStatus("gross", f), "warn");
  assert.equal(tileStatus("ar", f), "warn");
  assert.equal(tileStatus("stock", f), "warn");
  assert.equal(tileStatus("net", f), "ok");
});

test("wiring: the screen, the menu, the main-PC list and the permission check", () => {
  const server = read("./server/business-health.ts");
  assert.match(server, /name: "business-health\.getBusinessHealth"/);
  assert.match(server, /requireModule\(sql, context\.userId, "reports", "view"\)/);
  assert.match(server, /role === "ACCOUNTANT"/, "profit, cash and stock are for the administrator and the accountant");
  assert.match(server, /financialReport\(\{ data: \{ from, to \} \}\)/, "the P&L figures come from the P&L report code");
  assert.doesNotMatch(server, /\b(insert into|update |delete from)\b/i, "read-only");
  assert.match(read("../../desktop/server-fns-manifest.mjs"), /"business-health\.getBusinessHealth"/);
  const shell = read("../components/app-shell.tsx");
  assert.match(shell, /name: "Business Health", href: "\/business-health", module: "reports"/);
  assert.match(shell, /item\.href === "\/business-health" && !\["ADMIN", "SUPERADMIN", "ACCOUNTANT"\]/);
  const page = read("../routes/_authed/business-health.tsx");
  assert.match(page, /createFileRoute\("\/_authed\/business-health"\)/);
  assert.match(page, /printHtml\(/);
  assert.match(page, /downloadExcel\(/);
  assert.match(read("../routeTree.gen.ts"), /AuthedBusinessHealthRoute/);
});
