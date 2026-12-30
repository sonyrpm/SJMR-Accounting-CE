import type { DueReport } from "@/lib/due-report";
import { tablePack, type TableRow } from "@/lib/report-tables";
import type { StatementCompany } from "@/lib/report-platform";

/**
 * Export the same current-outstanding snapshot as the screen, including group totals and warnings.
 * Fix 743: print, PDF and Excel come from the common report platform; the columns are set in Settings > Report design.
 */
export function dueReportPack(data: DueReport, side: "sales" | "purchases", currency: string, company: StatementCompany = {}) {
  const title = side === "sales" ? "Due Invoices List" : "Due Purchase Bills";
  const warnings = [
    "Current outstanding only. Historical outstanding-as-of is not implemented. This is open documents only, not the whole customer or supplier control balance.",
    ...(data.discrepancyCount ? [`${data.discrepancyCount} over-settled documents excluded from the due total.`] : []),
    ...(data.unknownDueCount ? [`${data.unknownDueCount} documents have no due date and are excluded from Overdue / Not yet overdue filters.`] : []),
  ];
  const rows: TableRow[] = [];
  for (const group of data.groups) {
    rows.push({ no: `${group.partyCode} · ${group.partyName}`, rowKind: "section", partyCode: group.partyCode, party: group.partyName });
    for (const row of group.rows) {
      rows.push({ partyCode: group.partyCode, party: group.partyName, no: row.number, date: row.date, due: row.dueDate || "", total: row.total, paid: row.paid, credit: row.credit, outstanding: row.outstanding, status: row.status });
    }
    rows.push({ partyCode: group.partyCode, party: group.partyName, no: `${group.count} documents`, total: group.total, paid: group.paid, credit: group.credit, outstanding: group.outstanding, rowKind: "subtotal", moneyRole: "total" });
  }
  const pack = tablePack({
    reportKey: side === "sales" ? "due-sales" : "due-purchases",
    title,
    basis: data.basis,
    company,
    currency,
    rows,
    totals: { no: `Grand · ${data.partyCount} parties · ${data.documentCount} documents`, outstanding: data.outstanding },
    tiles: [
      { label: "Parties", value: String(data.partyCount) },
      { label: "Documents", value: String(data.documentCount) },
      { label: "Outstanding", value: data.outstanding, money: true },
    ],
    notes: warnings,
    // Excel keeps the party columns on every row so the sheet can be filtered by party
    excel: { name: "Outstanding", title, subtitle: `${data.basis} · ${currency}`, file: side === "sales" ? "due-invoices" : "due-bills", lead: [{ id: "partyCode", label: "Party code" }, { id: "party", label: "Party" }] },
  });
  const notes = { name: "Report notes", headers: ["Note"], rows: warnings.map((w) => [w]) };
  return { title, file: pack.file, html: pack.html, article: pack.article, fullHtml: pack.fullHtml, sheets: [...pack.sheets, notes] };
}
