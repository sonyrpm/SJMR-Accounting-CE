/** Fix 742: a small example report for the Report design screen, drawn by the real platform so what you see is what prints. */
import { activeReportDesign, REPORT_SETS, resolveColumns, rowKeyOf, type ReportDesign } from "@/lib/report-design";
import { statementDocument, type ReportColumn, type ReportDocument, type StatementCompany, type StatementLine } from "@/lib/statement-layout";

const LINES: StatementLine[] = [
  { date: "2026-03-12", kind: "Invoice", no: "2026/045", debit: 1312.5, credit: 0, balance: 1312.5, detail: "Supply and fixing" },
  { date: "2026-04-20", kind: "Receipt", no: "RV-0021", debit: 0, credit: 1000, balance: 312.5, detail: "Part payment" },
  { date: "2026-06-05", kind: "Invoice", no: "2026/078", debit: 840, credit: 0, balance: 1152.5, detail: "Service visit" },
  { date: "2026-07-18", kind: "Credit note", no: "CN/0004", debit: 0, credit: 52.5, balance: 1100, detail: "Returned item" },
];

export function sampleReportDoc(reportKey: string, design: ReportDesign = activeReportDesign(), company: StatementCompany = {}, currency = "AED"): ReportDocument {
  const co: StatementCompany = { company_name: "Your company name", address: "Office address", ...company, currency };
  if (reportKey === "cash-bank-statement") {
    const cols = resolveColumns(reportKey, design);
    const labelKey = cols.find((c) => !c.numeric)?.id ?? "narration";
    const columns: ReportColumn[] = cols.map((c) => ({ key: rowKeyOf(c.id), label: c.label, numeric: c.numeric, width: c.width, align: c.align, fmt: c.fmt }));
    const lines = [
      { date: "2026-03-14", no: "RV-0021", narration: "Receipt from customer", debit: 1000, credit: "", balance: 6000 },
      { date: "2026-04-02", no: "PV-0012", narration: "Supplier payment", debit: "", credit: 2000, balance: 4000 },
      { date: "2026-06-09", no: "RV-0034", narration: "Receipt from customer", debit: 840, credit: "", balance: 4840 },
    ];
    return {
      title: "Bank account statement",
      basis: "",
      company: co,
      currency,
      from: "2026-01-01",
      to: "2026-07-31",
      reportKey,
      identity: [{ label: "Account", value: "1010 Main bank" }, { label: "Type", value: "Bank" }],
      columns,
      rows: [{ [labelKey]: "Opening balance", balance: 5000, moneyRole: "total", rowKind: "open" }, ...lines],
      totals: { [labelKey]: "Period total and closing balance", debit: 1840, credit: 2000, balance: 4840 },
      tiles: [{ label: "Opening balance", value: 5000, money: true }, { label: "Total debit", value: 1840, money: true }, { label: "Total credit", value: 2000, money: true }, { label: "Closing balance", value: 4840, money: true }],
    };
  }
  const set = REPORT_SETS[reportKey];
  if (set && !["customer-statement", "supplier-statement", "account-statement"].includes(reportKey)) {
    // any other report: a few example rows made from the report's own columns
    const cols = resolveColumns(reportKey, design);
    const sample = (id: string, kind: "text" | "date" | "money" | "number" | "int" | "auto" | undefined, n: number, numeric: boolean): string | number =>
      kind === "date" ? `2026-0${3 + n}-${10 + n}` : numeric ? [1250.5, 840, 312.25][n] ?? 100 : id === "status" ? "Unpaid" : `Sample ${id} ${n + 1}`;
    const rows = [0, 1, 2].map((n) => Object.fromEntries(cols.map((x) => [x.id, x.fmt === "text" && x.numeric ? `${n + 1}` : sample(x.id, x.fmt, n, x.numeric)])));
    const totals = Object.fromEntries(cols.map((x, i) => [x.id, x.numeric && x.fmt !== "text" ? 2402.75 : i === 0 ? "Total" : ""]));
    return {
      title: set.label,
      basis: "",
      company: co,
      currency,
      from: "2026-01-01",
      to: "2026-07-31",
      reportKey,
      columns: cols.map((x) => ({ key: x.id, label: x.label, numeric: x.numeric, width: x.width, align: x.align, fmt: x.fmt })),
      rows,
      totals,
    };
  }
  const key = reportKey === "supplier-statement" || reportKey === "account-statement" ? reportKey : "customer-statement";
  return statementDocument({
    title: key === "supplier-statement" ? "Supplier statement" : key === "account-statement" ? "Account statement" : "Customer statement",
    company: co,
    party: { code: "CA101", name: "Sample customer", trn: "100123456700003", phone: "050 123 4567" },
    from: "2026-01-01",
    to: "2026-07-31",
    currency,
    opening: 0,
    closing: 1100,
    lines: LINES,
    reportKey: key,
    design,
    columns: null,
  });
}
