// Fix 287: phone card lists (tax invoices, receipts, purchase bills, vendor payments): the rules and the wiring.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { daysOld, dayLabel, docChip, dueTotal, filterCounts, groupByDay, isOverdueDoc, matchesFilter, OVERDUE_DAYS } from "./phone-list.ts";

const today = "2026-11-11";
const doc = (date: string, balance: number, status: string) => ({ date, balance, status });

test("days old, day labels and grouping by day (the list order is kept)", () => {
  assert.equal(daysOld("2026-11-10", today), 1);
  assert.equal(daysOld("2026-10-12", today), 30);
  assert.equal(Number.isNaN(daysOld("", today)), true);
  assert.equal(dayLabel("2026-11-11", today), "Today · 11 Nov");
  assert.equal(dayLabel("2026-11-10", today), "Yesterday · 10 Nov");
  assert.equal(dayLabel("2026-10-01", today), "01 Oct 2026");
  assert.equal(dayLabel("", today), "No date");
  const rows = [{ d: "2026-11-11" }, { d: "2026-11-11" }, { d: "2026-11-10" }, { d: "2026-11-11" }];
  const groups = groupByDay(rows, (r) => r.d, today);
  assert.deepEqual(groups.map((g) => g.rows.length), [2, 1, 1]);
});

test("overdue = unpaid and older than 30 days; paid, cancelled and draft are never overdue", () => {
  assert.equal(OVERDUE_DAYS, 30);
  assert.equal(isOverdueDoc(doc("2026-10-12", 100, "ISSUED"), today), false); // exactly 30 days
  assert.equal(isOverdueDoc(doc("2026-10-11", 100, "ISSUED"), today), true);
  assert.equal(isOverdueDoc(doc("2026-09-01", 0, "PAID"), today), false);
  assert.equal(isOverdueDoc(doc("2026-09-01", 100, "CANCELLED"), today), false);
  assert.equal(isOverdueDoc(doc("2026-09-01", 100, "DRAFT"), today), false);
  assert.equal(isOverdueDoc(doc("2026-09-01", 0.004, "ISSUED"), today), false); // a rounding crumb is paid
});

test("filters, counts and the total to collect", () => {
  const rows = [doc("2026-11-11", 0, "PAID"), doc("2026-11-11", 1575, "ISSUED"), doc("2026-09-01", 1230.5, "PARTIALLY_PAID"), doc("2026-11-01", 50, "CANCELLED")];
  assert.deepEqual(filterCounts(rows, today), { all: 4, unpaid: 2, overdue: 1, paid: 1 });
  assert.equal(rows.filter((r) => matchesFilter(r, "unpaid", today)).length, 2);
  assert.equal(rows.filter((r) => matchesFilter(r, "overdue", today)).length, 1);
  assert.equal(rows.filter((r) => matchesFilter(r, "all", today)).length, 4);
  assert.equal(dueTotal(rows), 2805.5); // cancelled and paid add nothing
});

test("chips: PAID green, overdue red with its age, unpaid amber, cancelled red", () => {
  assert.deepEqual(docChip(doc("2026-11-11", 0, "PAID"), today), { text: "PAID", tone: "ok" });
  assert.deepEqual(docChip(doc("2026-09-30", 10, "ISSUED"), today), { text: "OVERDUE 42d", tone: "bad" });
  assert.deepEqual(docChip(doc("2026-11-10", 10, "ISSUED"), today), { text: "ISSUED", tone: "wait" });
  assert.deepEqual(docChip(doc("2026-11-10", 10, "PARTIALLY_PAID"), today), { text: "PARTLY PAID", tone: "wait" });
  assert.deepEqual(docChip(doc("2026-11-10", 10, "CANCELLED"), today), { text: "CANCELLED", tone: "bad" });
});

test("wiring: the four lists use the phone cards; the table stays for wide screens; the menu is a sheet on a phone", () => {
  const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  for (const route of ["invoices", "receipts", "purchases", "vendor-payments"]) {
    assert.match(read(`src/routes/_authed/${route}/index.tsx`), /phone=\{\{/, route);
  }
  assert.match(read("src/routes/_authed/invoices/index.tsx"), /<PhoneFilterBar/);
  assert.match(read("src/routes/_authed/purchases/index.tsx"), /<PhoneFilterBar/);
  const list = read("src/components/data-list.tsx");
  assert.match(list, /sjmr-phone-only/);
  assert.match(list, /sjmr-has-phone/);
  const css = read("src/styles.css");
  assert.match(css, /html \.sjmr-has-phone \{\s*display: none !important;/);
  assert.match(css, /\.sjmr-phone-only \{\s*display: none;/);
  const menu = read("src/components/row-menu.tsx");
  assert.match(menu, /max-width: 640px/);
  assert.match(menu, /ph-sheet/);
  assert.match(menu, /label: "Open"/);
  // tapping a card (not a link or button) opens the card's own actions
  assert.match(read("src/components/phone-list.tsx"), /data-row-menu-trigger/);
});
