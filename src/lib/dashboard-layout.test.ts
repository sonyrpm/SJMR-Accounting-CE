import assert from "node:assert/strict";
import test from "node:test";
import { clampDashboard, clipPartyName, parseDashboardLayout, sanitizeNote, sanitizeUnpaid, SYSTEM_DASHBOARD } from "./dashboard-layout.ts";
import { newCompanyDashboard } from "./dashboard-defaults.ts";
import { unseenWhatsApp, whatsAppCardPref } from "./whatsapp-card.ts";
import { renderWhatsAppTemplate, unsupportedWhatsAppVars } from "./whatsapp-text.ts";

test("new UAE dashboard matches the requested order without changing the legacy fallback", () => {
  const before = JSON.stringify(SYSTEM_DASHBOARD);
  const layout = newCompanyDashboard("AE")!;
  assert.deepEqual(layout.widgets.filter(w => w.visible).map(w => w.id), [
    "kpi_month_sales", "kpi_year_sales", "kpi_outstanding_ar", "kpi_outstanding_ap",
    "kpi_overdue_ar", "kpi_overdue_ap", "kpi_current_quarter_vat", "kpi_previous_quarter_vat",
    "calculator", "note", "reminders", "unpaid_sales_invoices", "attention", "unpaid_purchase_bills", "pdc_summary",
  ]);
  assert.equal(layout.widgets.find(w => w.id === "note")?.w, 4);
  assert.equal(layout.widgets.find(w => w.id === "note")?.tint, "yellow");
  assert.deepEqual(layout.widgets.slice(0, 3).map(w => w.id), ["kpi_today_sales", "kpi_today_receipts", "kpi_month_sales"]);
  assert.deepEqual(layout.quickActions.filter(a => a.visible).map(a => a.id), ["new_invoice", "receipt", "purchase", "payment", "customer", "vendor"]);
  assert.equal(newCompanyDashboard("IN"), null);
  assert.equal(JSON.stringify(SYSTEM_DASHBOARD), before);
});

test("dashboard clamps rows and rejects bad json", () => {
  const layout = clampDashboard({ ...SYSTEM_DASHBOARD, widgets: SYSTEM_DASHBOARD.widgets.map((w) => w.id === "recent_invoices" ? { ...w, rows: 9999 } : w) });
  assert.equal(layout.widgets.find((w) => w.id === "recent_invoices")?.rows, 25);
  const bad = parseDashboardLayout("{");
  assert.equal(bad.ok, false);
  assert.equal(parseDashboardLayout("").ok, true);
  const old = clampDashboard({
    version: 1,
    quickActions: [{ id: "new_invoice", visible: true }, { id: "receipt", visible: true }],
    widgets: [{ id: "kpi_today_sales", type: "kpi", title: "Today's sales", visible: true, w: 3 }],
  });
  assert.equal(old.quickActions.find((q) => q.id === "new_invoice")?.visible, true);
  assert.equal(old.quickActions.find((q) => q.id === "local_backup")?.visible, false);
  assert.equal(old.quickActions.some((q) => q.id === "cloud_backup"), false, "Community Edition: no Cloud Backup shortcut");
  assert.equal(old.quickActions.find((q) => q.id === "manual_journal")?.visible, false);
  assert.equal(old.widgets.find((w) => w.id === "calculator")?.type, "calc");
  assert.equal(old.widgets.filter((w) => w.type === "kpi" && w.visible).length <= 8, true);
  const kept = clampDashboard({
    version: 1,
    widgets: [
      { id: "recent_invoices", type: "table", title: "Recent invoices", visible: true, w: 8, rows: 8 },
      { id: "calculator", type: "calc", title: "Simple Calculator", visible: false, w: 4 },
    ],
  });
  assert.equal(kept.widgets[0]?.id, "recent_invoices");
  assert.equal(kept.widgets[1]?.id, "calculator");
  assert.equal(kept.widgets.find((w) => w.id === "unpaid_sales_invoices")?.visible, true);
  assert.equal(kept.widgets.find((w) => w.id === "unpaid_purchase_bills")?.sort, "oldest");
  assert.ok((kept.widgets.findIndex((w) => w.id === "unpaid_sales_invoices") > 1));
  const unpaid = sanitizeUnpaid({ columns: ["balance", "status", "action"], visibleRows: 99, widthPt: -1, widths: { party: 10 } });
  assert.equal(unpaid.visibleRows, 12);
  assert.equal(unpaid.widthMode, "auto");
  assert.equal(unpaid.columns.includes("action"), true);
  assert.equal(clipPartyName("ABCDEFGHIJKLMNOPQRSTUVWXYZ123456", 30).length, 31);
  assert.equal(clipPartyName("Café", 30), "Café");
});

test("a custom note is plain text, capped, and kept in the layout", () => {
  const clean = sanitizeNote("<b>Hello</b><script>x</script>\nline");
  assert.equal(clean.text.includes("<"), false);
  assert.equal(sanitizeNote("x".repeat(1500)).text.length, 1000);
  const layout = clampDashboard({
    ...SYSTEM_DASHBOARD,
    widgets: [...SYSTEM_DASHBOARD.widgets, { id: "custom_note_ab12", type: "note", title: "Note", visible: true, w: 4, content: "Follow up" }],
  });
  assert.equal(layout.widgets.find((w) => w.id === "custom_note_ab12")?.content, "Follow up");
});

test("internal copy fills cash account and ignores unknown fields safely", () => {
  assert.deepEqual(unsupportedWhatsAppVars("{{cash_account}} {{document_type}}"), []);
  assert.equal(renderWhatsAppTemplate("{{cash_account}} {{missing}}", { cash_account: "Petty Cash" }), "Petty Cash ");
});
