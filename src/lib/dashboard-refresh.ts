/** Query keys the dashboard refresh button reloads. Notes and the calculator are not figures. */
export const DASHBOARD_REFRESH_KEYS = [
  "dashboard",
  "dashboard-stats",
  "dashboard-due",
  "unpaid-sales",
  "unpaid-purchases",
  "dashboard-reminders",
  "dashboard-vat-quarters",
] as const;

export const DASHBOARD_REFRESH_EVENT = "sjmr-dashboard-refresh";

export function dashboardRefreshNote(failed: boolean) {
  return failed ? "Some cards could not refresh" : "Updated";
}
