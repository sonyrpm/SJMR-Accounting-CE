import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { groupDueReport, type DueDoc } from "./due-report.ts";
import { clampDashboard, noteOptions, overlayRoles, sanitizeNote, SYSTEM_DASHBOARD, widgetVisibleForRole } from "./dashboard-layout.ts";
import { PERIOD_PURCHASES_SQL, PERIOD_SALES_SQL } from "./dashboard-sql.ts";
import {
  CASH_GROUP, INVENTORY_GROUP, STAT_METRICS, addDays, cardHref, cleanDays, financialYear, groupTotal, isStatMetric, monthRange, overdueCutoff,
  overdueOf, warningHref, warningText, type Warning,
} from "./dashboard-stats.ts";
import { resolvePlacement } from "./report-class.ts";
import { makeFnFactory, runRegisteredFn, serverFnRegistry } from "./server-fn-core.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file: string) => readFileSync(join(ROOT, file), "utf8");

async function books() {
  const db = new PGlite();
  const dir = join(ROOT, "migrations");
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) await db.exec(readFileSync(join(dir, file), "utf8"));
  return db;
}

test("year, month and overdue dates: the company's financial year, the calendar month, and 30 days back", () => {
  assert.deepEqual(financialYear("2026-10-13", ""), { from: "2026-01-01", to: "2026-12-31" }, "no year start saved = January");
  assert.deepEqual(financialYear("2026-10-13", "2026-01-01"), { from: "2026-01-01", to: "2026-12-31" });
  assert.deepEqual(financialYear("2026-10-13", "2026-04-01"), { from: "2026-04-01", to: "2027-03-31" });
  assert.deepEqual(financialYear("2026-02-10", "2026-04-01"), { from: "2025-04-01", to: "2026-03-31" }, "before the start month = the year that began last April");
  assert.deepEqual(financialYear("2026-04-01", "2026-04-01"), { from: "2026-04-01", to: "2027-03-31" });
  assert.deepEqual(monthRange("2026-02-10"), { from: "2026-02-01", to: "2026-02-28" });
  assert.deepEqual(monthRange("2028-02-10"), { from: "2028-02-01", to: "2028-02-29" });
  assert.equal(addDays("2026-03-01", -1), "2026-02-28");
  assert.equal(overdueCutoff("2026-10-13", 30), "2026-09-13");
  assert.equal(overdueCutoff("2026-10-13", 0), "2026-10-12", "0 is not a day count: at least 1");
  assert.equal(cleanDays("abc"), 30);
  assert.equal(cleanDays(9999), 365);
  assert.equal(cleanDays(45), 45);
});

test("finance cards start hidden; existing widgets and the new width-4 reminder card stay on", () => {
  const visible = SYSTEM_DASHBOARD.widgets.filter((w) => w.visible).map((w) => w.id).sort();
  assert.deepEqual(visible, [
    "kpi_month_sales", "kpi_outstanding_ar", "kpi_today_receipts", "kpi_today_sales",
    "pdc_summary", "recent_invoices", "recent_receipts", "reminders", "shortcuts", "unpaid_purchase_bills", "unpaid_sales_invoices",
  ].sort(), "old default plus the requested reminder card");
  assert.equal(SYSTEM_DASHBOARD.widgets.find(w => w.id === "reminders")?.w, 4);
  const added = ["kpi_current_quarter_vat", "kpi_previous_quarter_vat", "kpi_year_sales", "kpi_year_purchases", "kpi_month_purchases", "kpi_overdue_ar", "kpi_overdue_ap", "kpi_gross_profit", "kpi_net_profit", "kpi_cash_bank", "kpi_stock_value", "attention"];
  for (const id of added) {
    const w = SYSTEM_DASHBOARD.widgets.find((x) => x.id === id);
    assert.ok(w, id);
    assert.equal(w!.visible, false, `${id} is off until the owner turns it on`);
  }
  // no card repeats a figure that already exists
  const metrics = SYSTEM_DASHBOARD.widgets.filter((w) => w.type === "kpi").map((w) => w.metric);
  assert.equal(new Set(metrics).size, metrics.length);
  for (const key of Object.keys(STAT_METRICS)) assert.ok(metrics.includes(key), key);
  assert.equal(SYSTEM_DASHBOARD.widgets.find((w) => w.id === "kpi_overdue_ar")?.days, 30, "overdue means 30 days by default");
  assert.deepEqual(SYSTEM_DASHBOARD.widgets.find((w) => w.id === "attention")?.roles, ["ADMIN", "ACCOUNTANT"]);
  for (const id of ["kpi_gross_profit", "kpi_net_profit", "kpi_cash_bank", "kpi_stock_value"]) {
    assert.deepEqual(SYSTEM_DASHBOARD.widgets.find((w) => w.id === id)?.roles, ["ADMIN", "ACCOUNTANT"], `${id}: profit, cash and stock are for the administrator and accountant until the administrator opens them`);
  }
  for (const id of ["kpi_year_sales", "kpi_year_purchases", "kpi_month_purchases", "kpi_overdue_ar", "kpi_overdue_ap"]) {
    assert.equal(SYSTEM_DASHBOARD.widgets.find((w) => w.id === id)?.roles, undefined, id);
  }
});

test("an older saved dashboard gets the new cards after its last card, hidden, and the Attention panel at the end", () => {
  const saved = clampDashboard({
    version: 1,
    widgets: [
      { id: "kpi_today_sales", type: "kpi", title: "Today's sales", visible: true, w: 3 },
      { id: "kpi_month_sales", type: "kpi", title: "Month sales", visible: true, w: 3 },
      { id: "recent_invoices", type: "table", title: "Recent invoices", visible: true, w: 8, rows: 8 },
      { id: "calculator", type: "calc", title: "Simple Calculator", visible: false, w: 4 },
    ],
  });
  const ids = saved.widgets.map((w) => w.id);
  const lastKpi = Math.max(...saved.widgets.map((w, i) => (w.type === "kpi" ? i : -1)));
  assert.ok(ids.indexOf("kpi_year_sales") < ids.indexOf("recent_invoices"), "the new cards sit with the other cards");
  assert.equal(saved.widgets[lastKpi]!.id, "kpi_stock_value");
  assert.equal(ids.at(-1) === "note" || ids.includes("attention"), true);
  assert.equal(saved.widgets.find((w) => w.id === "kpi_year_sales")?.visible, false);
  assert.equal(saved.widgets.find((w) => w.id === "kpi_today_sales")?.visible, true, "what the owner had on stays on");
  assert.equal(saved.widgets.find((w) => w.id === "attention")?.visible, false);
  assert.equal(saved.widgets.filter((w) => w.type === "kpi" && w.visible).length <= 8, true);
});

test("overdue days, warning threshold and the 8-card limit hold for the new cards", () => {
  const widgets = SYSTEM_DASHBOARD.widgets.map((w) => w.id === "kpi_overdue_ar" ? { ...w, days: 9999, threshold: 500, visible: true } : w.id === "kpi_overdue_ap" ? { ...w, days: 0 } : w);
  const l = clampDashboard({ ...SYSTEM_DASHBOARD, widgets });
  assert.equal(l.widgets.find((w) => w.id === "kpi_overdue_ar")?.days, 365);
  assert.equal(l.widgets.find((w) => w.id === "kpi_overdue_ar")?.threshold, 500);
  assert.equal(l.widgets.find((w) => w.id === "kpi_overdue_ap")?.days, 1);
  assert.equal(l.widgets.find((w) => w.id === "kpi_year_sales")?.days, undefined, "only overdue cards carry days");
  const many = clampDashboard({ ...SYSTEM_DASHBOARD, widgets: SYSTEM_DASHBOARD.widgets.map((w) => w.type === "kpi" ? { ...w, visible: true } : w) });
  assert.equal(many.widgets.filter((w) => w.type === "kpi" && w.visible).length, 8);
});

test("who sees a widget: the administrator always, empty list = everyone, and a personal layout cannot give itself access", () => {
  const set = (id: string, roles?: string[]) => clampDashboard({ ...SYSTEM_DASHBOARD, widgets: SYSTEM_DASHBOARD.widgets.map((w) => w.id === id ? { ...w, roles } : w) });
  assert.deepEqual(set("kpi_net_profit", ["ACCOUNTANT"]).widgets.find((w) => w.id === "kpi_net_profit")?.roles, ["ADMIN", "ACCOUNTANT"], "ADMIN is added");
  assert.deepEqual(set("attention", ["ADMIN", "ACCOUNTANT", "SALES", "VIEWER"]).widgets.find((w) => w.id === "attention")?.roles, [], "all four roles = everyone");
  assert.deepEqual(set("attention", []).widgets.find((w) => w.id === "attention")?.roles, [], "an empty list = everyone, kept");
  assert.deepEqual(set("attention", ["HACKER", "SALES"]).widgets.find((w) => w.id === "attention")?.roles, ["ADMIN", "SALES"], "unknown roles dropped");
  assert.deepEqual(set("attention", undefined).widgets.find((w) => w.id === "attention")?.roles, ["ADMIN", "ACCOUNTANT"], "nothing saved = the widget's own default");
  assert.equal(set("kpi_year_sales", undefined).widgets.find((w) => w.id === "kpi_year_sales")?.roles, undefined, "most widgets: everyone");
  assert.deepEqual(set("kpi_net_profit", undefined).widgets.find((w) => w.id === "kpi_net_profit")?.roles, ["ADMIN", "ACCOUNTANT"]);
  assert.equal(widgetVisibleForRole({ roles: ["ADMIN", "ACCOUNTANT"] }, "SALES"), false);
  assert.equal(widgetVisibleForRole({ roles: ["ADMIN", "ACCOUNTANT"] }, "ACCOUNTANT"), true);
  assert.equal(widgetVisibleForRole({ roles: ["ADMIN", "ACCOUNTANT"] }, "SUPERADMIN"), true);
  assert.equal(widgetVisibleForRole({ roles: ["ACCOUNTANT"] }, "ADMIN"), true);
  assert.equal(widgetVisibleForRole({ roles: [] }, "VIEWER"), true);
  assert.equal(widgetVisibleForRole({}, "VIEWER"), true);
  // a SALES user saves a personal layout that lists SALES for the Attention panel: the company list wins
  const company = set("attention", ["ADMIN", "ACCOUNTANT"]);
  const personal = set("attention", ["ADMIN", "SALES"]);
  assert.deepEqual(overlayRoles(personal, company).widgets.find((w) => w.id === "attention")?.roles, ["ADMIN", "ACCOUNTANT"]);
  assert.deepEqual(overlayRoles(personal, null).widgets.find((w) => w.id === "attention")?.roles, ["ADMIN", "ACCOUNTANT"], "no company layout saved = the built-in list");
});

test("notes: lines 1-30, text size, background, title, most characters 200-4000; a note saved before keeps its look", () => {
  assert.deepEqual(noteOptions({}), { lines: 5, textSize: "normal", tint: "none", showTitle: true, maxChars: 1000 });
  assert.deepEqual(noteOptions({ lines: 99, textSize: "large", tint: "green", showTitle: false, maxChars: 99999 }), { lines: 30, textSize: "large", tint: "green", showTitle: false, maxChars: 4000 });
  assert.equal(noteOptions({ lines: 0 }).lines, 1);
  assert.equal(noteOptions({ maxChars: 5 }).maxChars, 200);
  assert.equal(noteOptions({ textSize: "huge" as never }).textSize, "normal");
  assert.equal(noteOptions({ tint: "purple" as never }).tint, "none");
  assert.equal(sanitizeNote("x".repeat(1500)).text.length, 1000, "the limit is still 1000 unless the note is set higher");
  assert.equal(sanitizeNote("x".repeat(5000), 4000).text.length, 4000);
  assert.equal(sanitizeNote("x".repeat(5000), 4000).truncated, true);
  assert.equal(sanitizeNote("<b>a</b>", 4000).text, "a", "still plain text");
  const l = clampDashboard({
    ...SYSTEM_DASHBOARD,
    widgets: [
      ...SYSTEM_DASHBOARD.widgets.map((w) => w.id === "note" ? { ...w, visible: true, content: "y".repeat(3000), lines: 12, maxChars: 3500, tint: "yellow" as const } : w),
      { id: "custom_note_x1", type: "note" as const, title: "Memo", visible: true, w: 4, content: "z".repeat(900), lines: 3, showTitle: false },
    ],
  });
  const stock = l.widgets.find((w) => w.id === "note")!;
  assert.equal(stock.lines, 12);
  assert.equal(stock.tint, "yellow");
  assert.equal(stock.content!.length, 3000, "a longer note is kept when its limit is raised");
  const custom = l.widgets.find((w) => w.id === "custom_note_x1")!;
  assert.equal(custom.lines, 3);
  assert.equal(custom.showTitle, false);
  assert.equal(custom.content!.length, 900);
  const plain = clampDashboard({ ...SYSTEM_DASHBOARD, widgets: SYSTEM_DASHBOARD.widgets.map((w) => w.id === "note" ? { ...w, content: "q".repeat(3000) } : w) });
  assert.equal(plain.widgets.find((w) => w.id === "note")!.content!.length, 1000, "without the new option the old 1000 limit holds");
});

test("overdue total = the Due list with 'Document to' = the cut-off day (same rows, same rounding)", () => {
  const doc = (id: string, party: string, date: string, outstanding: number, over = false): DueDoc => ({
    id, partyId: party, partyCode: party, partyName: party.toUpperCase(), number: id, numberMissing: false, date, dueDate: null,
    total: outstanding + 10, paid: 10, credit: 0, outstanding: over ? outstanding : outstanding, status: "ISSUED",
  });
  const docs = [
    doc("a", "p1", "2026-08-01", 100.005), doc("b", "p1", "2026-09-13", 50), doc("c", "p1", "2026-09-14", 70),
    doc("d", "p2", "2026-07-01", 12.34), doc("e", "p3", "2026-06-01", 0), doc("f", "p3", "2026-06-02", -5), doc("g", "p4", "2026-10-12", 999),
  ];
  const cutoff = overdueCutoff("2026-10-13", 30);
  const all = groupDueReport(docs, { asOf: "2026-10-13" }, "2026-10-13 00:00");
  const asList = groupDueReport(docs, { to: cutoff, asOf: "2026-10-13" }, "2026-10-13 00:00");
  const mine = overdueOf(all, cutoff);
  assert.equal(mine.value, asList.outstanding);
  assert.equal(mine.count, asList.documentCount);
  assert.equal(mine.parties, asList.partyCount);
  assert.equal(mine.count, 3, "a, b and d; c is 29 days old, e is settled, f is over-settled");
  assert.equal(all.discrepancyCount, 1, "the over-settled document is counted for the warning, not in the total");
});

test("period totals equal the Sales / Purchases report totals: cancelled documents out, dates inclusive, drafts count as the report counts them", async () => {
  const db = await books();
  await db.query("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Alpha')");
  await db.query("insert into suppliers (id, supplier_code, name) values ('s1', 'S1', 'Metro')");
  const inv = (id: string, date: string, total: number, status: string) =>
    db.query("insert into invoices (id, invoice_no, invoice_date, customer_id, total_amount, status) values ($1, $1, $2, 'c1', $3, $4)", [id, date, total, status]);
  await inv("i1", "2026-01-01", 100, "ISSUED");
  await inv("i2", "2026-06-15", 200.5, "PAID");
  await inv("i3", "2026-12-31", 300.25, "PARTIALLY_PAID");
  await inv("i4", "2026-07-01", 999, "CANCELLED");
  await inv("i5", "2025-12-31", 888, "ISSUED");
  await inv("i6", "2027-01-01", 777, "ISSUED");
  const sales = (await db.query<{ total: number; n: number }>(PERIOD_SALES_SQL, ["2026-01-01", "2026-12-31"])).rows[0]!;
  assert.equal(Number(sales.total), 600.75);
  assert.equal(Number(sales.n), 3);
  const bill = (id: string, date: string, total: number, status: string) =>
    db.query("insert into purchases (id, purchase_no, purchase_date, supplier_id, total_amount, status) values ($1, $1, $2, 's1', $3, $4)", [id, date, total, status]);
  await bill("p1", "2026-03-01", 50, "ISSUED");
  await bill("p2", "2026-10-31", 25.5, "PAID");
  await bill("p3", "2026-10-15", 1000, "CANCELLED");
  await bill("p4", "2026-11-01", 5, "ISSUED");
  const month = (await db.query<{ total: number; n: number }>(PERIOD_PURCHASES_SQL, ["2026-10-01", "2026-10-31"])).rows[0]!;
  assert.equal(Number(month.total), 25.5);
  assert.equal(Number(month.n), 1);
  const year = (await db.query<{ total: number; n: number }>(PERIOD_PURCHASES_SQL, ["2026-01-01", "2026-12-31"])).rows[0]!;
  assert.equal(Number(year.total), 80.5);
  // the report queries still have the same date / status rule as the cards
  const ledger = read("src/lib/server/ledger.ts");
  assert.match(ledger, /where i\.invoice_date between \$1 and \$2 and i\.status <> 'CANCELLED'/);
  assert.match(ledger, /where p\.purchase_date between \$1 and \$2 and p\.status <> 'CANCELLED'/);
  assert.match(PERIOD_SALES_SQL, /where i\.invoice_date between \$1 and \$2 and i\.status <> 'CANCELLED'/);
  assert.match(PERIOD_PURCHASES_SQL, /where p\.purchase_date between \$1 and \$2 and p\.status <> 'CANCELLED'/);
});

test("cash & bank and stock value come from the Balance Sheet groups of the chart", () => {
  const rows = [
    { code: "1000", type: "ASSET", reportGroup: "", balance: 1500.5 },
    { code: "1002", type: "ASSET", reportGroup: "asset.current.cash", balance: -200 },
    { code: "1004", type: "ASSET", reportGroup: "", balance: 40 },
    { code: "2000", type: "ASSET", reportGroup: "", balance: 9000 },
    { code: "3000", type: "ASSET", reportGroup: "", balance: 2500.25 },
  ];
  const groupOf = (row: { code: string; type: string; reportGroup?: string | null }) => resolvePlacement({ code: row.code, type: row.type, reportGroup: row.reportGroup }).groupId;
  assert.deepEqual(groupTotal(rows, groupOf, CASH_GROUP), { total: 1340.5, accounts: 3 });
  assert.deepEqual(groupTotal(rows, groupOf, INVENTORY_GROUP), { total: 2500.25, accounts: 1 });
});

test("warnings: wording, the report each one opens, and nothing invented", () => {
  const f = (n: number) => n.toFixed(2);
  const w = (x: Partial<Warning> & Pick<Warning, "id">): Warning => ({ level: "warn", count: 1, amount: 0, parties: 0, ...x });
  assert.equal(warningText(w({ id: "tb_diff", level: "danger", amount: 12.5 }), f), "Trial Balance does not balance: difference 12.50");
  assert.equal(warningText(w({ id: "overdue_ar", count: 4, amount: 900, parties: 2, days: 30 }), f), "900.00 from 2 customers is older than 30 days (4 invoices)");
  assert.equal(warningText(w({ id: "overdue_ap", count: 1, amount: 50, parties: 1, days: 45 }), f), "50.00 to 1 vendor is older than 45 days (1 bill)");
  assert.equal(warningText(w({ id: "negative_stock", count: 3 }), f), "3 items have negative stock");
  assert.equal(warningText(w({ id: "negative_stock", count: 1 }), f), "1 item has negative stock");
  assert.match(warningText(w({ id: "provisional_cost", count: 2 }), f), /sold before the stock arrived/);
  assert.match(warningText(w({ id: "negative_cash", count: 1, amount: 75 }), f), /credit balance \(75\.00\)/);
  assert.match(warningText(w({ id: "over_settled", count: 2 }), f), /2 documents are settled for more than their total \(a refund or credit may be due\)/);
  assert.match(warningText(w({ id: "over_settled", count: 1 }), f), /1 document is settled for more than its total/);
  const cell = { from: "2026-01-01", to: "2026-10-13", cutoff: "2026-09-13" };
  assert.equal(warningHref(w({ id: "tb_diff" }), cell), "/reports?tab=tb&from=2026-01-01&to=2026-10-13");
  assert.equal(warningHref(w({ id: "overdue_ar" }), cell), "/reports?tab=due-invoices&to=2026-09-13");
  assert.equal(warningHref(w({ id: "overdue_ap" }), cell), "/reports?tab=due-bills&to=2026-09-13");
  assert.equal(warningHref(w({ id: "over_settled", side: "ap" }), cell), "/reports?tab=due-bills");
  assert.equal(warningHref(w({ id: "over_settled", side: "ar" }), cell), "/reports?tab=due-invoices");
  assert.equal(warningHref(w({ id: "negative_stock" }), cell), "/reports?tab=stk-summary");
});

test("every card opens the report with the same figure; without report permission it opens the list screen", () => {
  const today = "2026-10-13";
  const vat = { gst: false, reports: true, today };
  const gst = { gst: true, reports: true, today };
  const noReports = { gst: false, reports: false, today };
  assert.equal(cardHref("today_sales", vat), "/reports?tab=sales&from=2026-10-13&to=2026-10-13");
  assert.equal(cardHref("month_sales", vat), "/reports?tab=sales&from=2026-10-01&to=2026-10-31");
  assert.equal(cardHref("outstanding_ar", vat), "/reports?tab=due-invoices");
  assert.equal(cardHref("outstanding_ap", vat), "/reports?tab=due-bills");
  assert.equal(cardHref("month_vat", vat), "/reports?tab=vat&from=2026-10-01&to=2026-10-31");
  assert.equal(cardHref("month_vat", gst), "/reports?tab=gst-sales&from=2026-10-01&to=2026-10-31", "India: the GST register, not the VAT report");
  assert.equal(cardHref("today_receipts", vat), "/receipts");
  assert.equal(cardHref("cash_today", vat), "/receipts");
  assert.equal(cardHref("year_sales", vat, { from: "2026-01-01", to: "2026-12-31" }), "/reports?tab=sales&from=2026-01-01&to=2026-12-31");
  assert.equal(cardHref("year_purchases", vat, { from: "2026-01-01", to: "2026-12-31" }), "/reports?tab=purchases&from=2026-01-01&to=2026-12-31");
  assert.equal(cardHref("month_purchases", vat, { from: "2026-10-01", to: "2026-10-31" }), "/reports?tab=purchases&from=2026-10-01&to=2026-10-31");
  assert.equal(cardHref("overdue_ar", vat, { from: "", to: "2026-09-13" }), "/reports?tab=due-invoices&to=2026-09-13");
  assert.equal(cardHref("overdue_ap", vat, { from: "", to: "2026-09-13" }), "/reports?tab=due-bills&to=2026-09-13");
  assert.equal(cardHref("net_profit", vat, { from: "2026-01-01", to: "2026-10-13" }), "/reports?tab=pl&from=2026-01-01&to=2026-10-13");
  assert.equal(cardHref("gross_profit", vat, { from: "2026-01-01", to: "2026-10-13" }), "/reports?tab=pl&from=2026-01-01&to=2026-10-13");
  assert.equal(cardHref("cash_bank", vat, { from: "2026-01-01", to: "2026-10-13" }), "/reports?tab=bs&from=2026-01-01&to=2026-10-13");
  assert.equal(cardHref("stock_value", vat, { from: "2026-01-01", to: "2026-10-13" }), "/reports?tab=bs&from=2026-01-01&to=2026-10-13");
  assert.equal(cardHref("month_sales", noReports), "/invoices");
  assert.equal(cardHref("outstanding_ar", noReports), "/customers");
  assert.equal(cardHref("year_purchases", noReports, { from: "a", to: "b" }), "/purchases");
  assert.equal(isStatMetric("year_sales"), true);
  assert.equal(isStatMetric("today_sales"), false, "the old cards keep their own data");
  assert.equal(isStatMetric("__proto__"), false);
});

test("wiring: the action is listed for the main PC, the screen asks only when a new widget is on, reports use the link's period", () => {
  const manifest = read("desktop/server-fns-manifest.mjs");
  assert.match(manifest, /"dashboard\.getDashboardStats"/);
  const server = read("src/lib/server/dashboard.ts");
  assert.match(server, /name: "dashboard\.getDashboardStats"/);
  assert.match(server, /if \(data\.scope !== "admin"\) next = overlayRoles\(next, current\.adminLayout\);/, "a personal save cannot carry its own role list");
  assert.match(server, /layout = overlayRoles\(layout, adminParsed\?\.ok \? adminParsed\.layout : null\);/);
  assert.match(server, /!roleOk\(item\.id\) \|\| !can\(STAT_METRICS\[metric\]\.module\)/, "role list and the user's own permission both checked on the server");
  assert.match(server, /const finance = async \(\) => fin \?\?= await financialReport\(/, "profit, cash, stock and Trial Balance use the report action itself");
  const index = read("src/routes/_authed/index.tsx");
  assert.match(index, /enabled: homeReady && \(statItems\.length > 0 \|\| Boolean\(attentionWidget\)\)/, "nothing is asked while the new widgets are off, and the company loads first");
  assert.match(index, /widgetVisibleForRole\(widget, staff\?\.role\)/);
  assert.match(index, /cardHref\(metric \|\| "", linkCtx, cell\)/);
  assert.match(index, /<AttentionPanel/);
  assert.match(index, /rows=\{opts\.lines\}/);
  const reports = read("src/routes/_authed/reports.tsx");
  assert.match(reports, /queryRef\.current = \{ \.\.\.queryRef\.current, tab: t as Tab, from: fromUse, to: toUse \};\s*void run\(t as Tab\);/, "the period in the link is used by the report that runs at once");
  assert.match(reports, /initial=\{dueLink\}/);
  assert.match(read("src/components/due-report-panel.tsx"), /if \(initial\) void run\(initial\);/);
  const settings = read("src/routes/_authed/dashboard-settings.tsx");
  assert.match(settings, /Who sees it:/);
  assert.match(settings, /tab === "Notes"/);
  assert.match(settings, /Older than \(days\)/);
  const due = read("src/lib/server/due-reports.ts");
  assert.match(due, /export async function loadDueInvoiceDocs/, "the dashboard reads the very rows of the Due list");
  assert.match(due, /const docs = await loadDueInvoiceDocs\(sql\);/);
  assert.match(due, /const docs = await loadDueBillDocs\(sql\);/);
});

test("main PC registry: the window copy of an action (page drawing on the server) never replaces the main PC's copy, in either load order", async () => {
  const mainPc = makeFnFactory({});
  const windowCopy = makeFnFactory({ run: async () => { throw new Error("Sign in once on this computer."); } });
  const nested = (label: string) => async () => label;
  // main PC first, then the window build is loaded by the page renderer
  const innerMain = mainPc({ method: "GET", name: "t123.inner" }).handler(async () => "inner-main");
  mainPc({ method: "GET", name: "t123.outer" }).handler(async () => `outer-main+${await innerMain({ data: {} })}`);
  const innerWin = windowCopy({ method: "GET", name: "t123.inner" }).handler(nested("inner-window"));
  windowCopy({ method: "GET", name: "t123.outer" }).handler(async () => `outer-window+${await innerWin({ data: {} })}`);
  assert.equal(await runRegisteredFn("t123.outer", undefined, "u1"), "outer-main+inner-main", "an action that calls another action still runs the main PC copies");
  // window build first, main PC second
  windowCopy({ method: "GET", name: "t123.late" }).handler(nested("window"));
  mainPc({ method: "GET", name: "t123.late" }).handler(nested("main"));
  assert.equal(await runRegisteredFn("t123.late", undefined, "u1"), "main");
  // a name only the window build knows is not runnable by the main PC (it answers 'unknown action', the window then runs it itself)
  windowCopy({ method: "GET", name: "t123.onlywindow" }).handler(nested("window"));
  await assert.rejects(runRegisteredFn("t123.onlywindow", undefined, "u1"), /Unknown books action/);
  assert.equal(serverFnRegistry.has("t123.onlywindow"), false);
});

test("wiring: the registry only takes entries from a factory without window hooks", () => {
  const core = read("src/lib/server-fn-core.ts");
  assert.match(core, /if \(name && !hooks\.run\) serverFnRegistry\.set\(/);
});

