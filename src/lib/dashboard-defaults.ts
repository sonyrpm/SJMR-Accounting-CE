import { clampDashboard, SYSTEM_DASHBOARD, type DashLayout } from "./dashboard-layout.ts";

/** Initial company layout only. Never used as an upgrade fallback for existing books. */
export function newCompanyDashboard(regime: string): DashLayout | null {
  if (regime !== "AE") return null;
  const order = [
    "kpi_today_sales", "kpi_today_receipts",
    "kpi_month_sales", "kpi_year_sales", "kpi_outstanding_ar", "kpi_outstanding_ap",
    "kpi_overdue_ar", "kpi_overdue_ap", "kpi_current_quarter_vat", "kpi_previous_quarter_vat",
    "calculator", "note", "reminders", "unpaid_sales_invoices", "attention", "unpaid_purchase_bills", "pdc_summary", "kpi_month_vat",
  ];
  const listed = new Set(order);
  const visible = new Set(order.filter(id => !["kpi_today_sales", "kpi_today_receipts", "kpi_month_vat"].includes(id)));
  const widgets = SYSTEM_DASHBOARD.widgets.map(widget => ({
    ...widget,
    visible: visible.has(widget.id),
    ...(widget.id === "note" ? { w: 4, tint: "yellow" as const } : {}),
  }));
  const quick = new Set(["new_invoice", "receipt", "purchase", "payment", "customer", "vendor"]);
  return clampDashboard({
    ...SYSTEM_DASHBOARD,
    widgets: [...order.map(id => widgets.find(widget => widget.id === id)!), ...widgets.filter(widget => !listed.has(widget.id))],
    quickActions: SYSTEM_DASHBOARD.quickActions.map(action => ({ ...action, visible: quick.has(action.id) })),
  });
}
