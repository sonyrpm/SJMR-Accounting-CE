import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  UNPAID_CARD_MIN_PX,
  UNPAID_COL_MAX,
  UNPAID_COL_MIN,
  cardWidthAfterDrag,
  columnWidthAfterDrag,
  groupDashboardSlots,
  sanitizeUnpaid,
} from "./dashboard-layout.ts";

const read = (file: string) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");

test("a dragged unpaid column stays inside 40 to 600 points and leaves the others alone", () => {
  assert.equal(columnWidthAfterDrag(80, 0), 80);
  assert.equal(columnWidthAfterDrag(80, 96), 152);
  assert.equal(columnWidthAfterDrag(80, -1000), UNPAID_COL_MIN);
  assert.equal(columnWidthAfterDrag(80, 10000), UNPAID_COL_MAX);
  const before = sanitizeUnpaid({ widths: { party: 200, number: 80 } });
  const party = columnWidthAfterDrag(before.widths.party, 48);
  assert.equal(party, 236);
  assert.equal(before.widths.number, 80);
});

test("a dragged unpaid card stays on the dashboard row and a missing width stays the default grid", () => {
  assert.equal(cardWidthAfterDrag(500, 40, 900), 540);
  assert.equal(cardWidthAfterDrag(500, -400, 900), UNPAID_CARD_MIN_PX);
  assert.equal(cardWidthAfterDrag(500, 800, 900), 900);
  assert.equal(sanitizeUnpaid({}).cardPx, 0);
  assert.equal(sanitizeUnpaid({ cardPx: 100 }).cardPx, 0);
  assert.equal(sanitizeUnpaid({ cardPx: 480 }).cardPx, 480);
  assert.equal(sanitizeUnpaid({ cardPx: 9000 }).cardPx, 4000);
});

test("the two unpaid cards share a row only when they are next to each other", () => {
  const slots = groupDashboardSlots([
    { id: "unpaid_sales_invoices" },
    { id: "attention" },
    { id: "unpaid_purchase_bills" },
    { id: "note" },
  ]);
  assert.equal(slots.length, 4);
  assert.equal(slots.every((slot) => slot.kind === "widget"), true);
  const paired = groupDashboardSlots([
    { id: "kpi_month_sales" },
    { id: "unpaid_purchase_bills" },
    { id: "unpaid_sales_invoices" },
    { id: "note" },
  ]);
  assert.equal(paired[1]?.kind, "unpaid-pair");
  assert.deepEqual(paired[1]?.kind === "unpaid-pair" ? paired[1].widgets.map((widget) => widget.id) : [], ["unpaid_purchase_bills", "unpaid_sales_invoices"]);
  assert.equal(paired[2]?.kind, "widget");
});

test("the unpaid cards drag the card edge and each column, and a locked layout has no grip", () => {
  const card = read("src/components/unpaid-dashboard.tsx");
  const page = read("src/routes/_authed/index.tsx");
  assert.match(card, /cursor-ew-resize/);
  assert.match(card, /cursor-col-resize/);
  assert.match(card, /!locked && onLiveCard/);
  assert.match(card, /!locked \?/);
  assert.match(card, /Could not save this table/);
  assert.match(page, /data-dash-row/);
  assert.match(page, /groupDashboardSlots/);
});
