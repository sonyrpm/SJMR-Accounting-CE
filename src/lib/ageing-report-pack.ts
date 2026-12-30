import { AGE_BANDS, AGE_LABELS, type AgeingReport } from "@/lib/ageing-report";
import { tablePack, type TableRow } from "@/lib/report-tables";
import type { StatementCompany } from "@/lib/report-platform";

/**
 * Fix 756: print, PDF and Excel of the ageing report from the common report platform.
 * The columns, headings, widths and formats are set in Settings > Report design (`ageing-customers` / `ageing-vendors`).
 */
export function ageingReportPack(data: AgeingReport, side: "customers" | "vendors", currency: string, company: StatementCompany = {}) {
  const title = side === "customers" ? "Customer Ageing" : "Vendor Ageing";
  const rows: TableRow[] = data.rows.map((r) => ({
    code: r.partyCode,
    party: r.partyName,
    current: r.current,
    d30: r.d30,
    d60: r.d60,
    d90: r.d90,
    over90: r.over90,
    total: r.total,
    oldest: r.oldestDays,
    docs: r.count,
  }));
  const totals: TableRow = { party: `Total · ${data.partyCount} ${side === "customers" ? "customers" : "vendors"}`, current: data.totals.current, d30: data.totals.d30, d60: data.totals.d60, d90: data.totals.d90, over90: data.totals.over90, total: data.totals.total, docs: data.totals.count };
  const notes = [
    data.note,
    "Open documents only, at their current outstanding balance. A past date is not rebuilt. This is not the whole control account: opening balances and journals without a document are not included.",
    ...(data.discrepancyCount ? [`${data.discrepancyCount} over-settled document${data.discrepancyCount === 1 ? " is" : "s are"} left out of the totals. Open the document to review it. Nothing was changed.`] : []),
  ];
  const pct = (amount: number) => (data.totals.total > 0 ? `${Math.round((amount / data.totals.total) * 1000) / 10}%` : "0%");
  const pack = tablePack({
    reportKey: side === "customers" ? "ageing-customers" : "ageing-vendors",
    title,
    basis: `As at ${data.asOf} · ${data.basis === "due" ? "aged from the due date" : "aged from the document date"}`,
    company,
    currency,
    rows,
    totals,
    tiles: [
      { label: "Total outstanding", value: data.totals.total, money: true },
      { label: "Past due", value: data.overdue, money: true },
      { label: "Past due share", value: `${data.overduePct}%` },
      { label: AGE_LABELS.over90, value: `${data.totals.over90.toFixed(2)} (${pct(data.totals.over90)})` },
    ],
    notes,
    excel: { name: title, title, subtitle: `As at ${data.asOf} · ${currency}`, file: side === "customers" ? "customer-ageing" : "vendor-ageing", lead: [{ id: "code", label: side === "customers" ? "Customer code" : "Vendor code" }] },
  });
  const share = {
    name: "Band share",
    headers: ["Band", "Amount", "Share"],
    rows: AGE_BANDS.map((b) => [AGE_LABELS[b], data.totals[b], pct(data.totals[b])]),
  };
  const noteSheet = { name: "Report notes", headers: ["Note"], rows: notes.map((n) => [n]) };
  return { title, file: pack.file, html: pack.html, article: pack.article, fullHtml: pack.fullHtml, sheets: [...pack.sheets, share, noteSheet] };
}
