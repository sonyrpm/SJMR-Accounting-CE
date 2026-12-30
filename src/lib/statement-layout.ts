import { taxIdLabel } from "@/lib/tax-id-label";
import { statementColumnsFor, rowKeyOf, activeReportDesign, type ReportDesign } from "@/lib/report-design";
import {
  escapeHtml,
  printedMoney,
  safeLogoUrl,
  platformArticleHtml,
  platformDocumentHtml,
  type ReportColumn,
  type ReportDocument,
  type ReportRow,
  type ReportSection,
  type ReportTile,
  type StatementCompany,
} from "@/lib/report-platform";
import type { StatementColumnId } from "@/lib/statement-columns";
import { groupLedgerLines, subAccountTotals, type SubAccountRow } from "@/lib/ledger-sub-accounts";

export { escapeHtml, printedMoney, safeLogoUrl };
export type { ReportColumn, ReportDocument, ReportRow, ReportSection, ReportTile, StatementCompany };

export type StatementLine = {
  date: string;
  kind: string;
  no: string;
  debit: number;
  credit: number;
  balance: number;
  detail?: string;
  /** Fix 752: the customer / vendor tag of a ledger line (used to group the lines under a party) */
  partyId?: string;
};

export type StatementInput = {
  title: string;
  company: StatementCompany;
  party: { code?: string; name?: string; trn?: string; phone?: string; address?: string };
  from: string;
  to: string;
  currency?: string;
  opening: number;
  closing: number;
  lines: StatementLine[];
  generatedAt?: string;
  /** Columns the PC chose on the statement screen (Fix 141); empty = the report's own columns from Report design, else the standard ones. */
  columns?: StatementColumnId[] | null;
  /** Which report's columns apply (Settings > Report design); customer statement when not given. */
  reportKey?: "customer-statement" | "supplier-statement" | "account-statement";
  basis?: string;
  printedBy?: string;
  design?: ReportDesign;
  /** Fix 752: sub-accounts of a ledger account (summary table above the lines, or the lines grouped under each party) */
  subAccounts?: { mode: "summary" | "grouped"; type: string; rows: SubAccountRow[]; unassigned: SubAccountRow | null };
};

/** The statement as a report document: tiles, identity box, ledger table with opening and closing rows. */
export function statementDocument(input: StatementInput): ReportDocument {
  const design = input.design ?? activeReportDesign();
  const currency = input.currency || input.company.currency || "AED";
  const debit = input.lines.reduce((sum, line) => sum + (Number(line.debit) || 0), 0);
  const credit = input.lines.reduce((sum, line) => sum + (Number(line.credit) || 0), 0);
  const reportKey = input.reportKey ?? "customer-statement";
  const identity = [
    ["Name", input.party.name || ""],
    ["Code", input.party.code || ""],
    [taxIdLabel(), input.party.trn || ""],
    ["Phone", input.party.phone || ""],
    ["Address", input.party.address || ""],
  ].filter((pair) => pair[1]);
  const resolved = statementColumnsFor(reportKey, input.columns ?? null, design);
  // The label of the opening and closing rows goes in the first column that is not a number.
  const labelId = resolved.find((c) => !c.numeric)?.id;
  const columns: ReportColumn[] = resolved.map((c) => ({ key: rowKeyOf(c.id), label: c.label, numeric: c.numeric, width: c.width, align: c.align, fmt: c.fmt }));
  const lineRow = (line: StatementLine): ReportRow => ({
    date: line.date,
    kind: line.kind,
    narration: line.detail || "",
    no: line.no,
    // a zero amount is left blank (Fix 145): only the side that has an amount shows it
    debit: line.debit || "",
    credit: line.credit || "",
    balance: line.balance,
  });
  const sub = input.subAccounts;
  const firstKey = columns[0]?.key || "date";
  const rows: ReportRow[] = [
    { ...(labelId ? { [rowKeyOf(labelId)]: "Opening balance" } : {}), balance: input.opening, moneyRole: "total", rowKind: "open" },
  ];
  if (sub?.mode === "grouped") {
    // each customer / vendor: heading, its own opening, its lines (balance runs inside the party), subtotal
    for (const group of groupLedgerLines(sub.type, input.lines, { rows: sub.rows, unassigned: sub.unassigned })) {
      rows.push({ [firstKey]: group.row.name, rowKind: "section" });
      rows.push({ ...(labelId ? { [rowKeyOf(labelId)]: `Opening — ${group.row.name}` } : {}), balance: group.row.opening, rowKind: "muted" });
      for (const line of group.lines) rows.push(lineRow(line));
      rows.push({
        ...(labelId ? { [rowKeyOf(labelId)]: `Total — ${group.row.name}` } : {}),
        debit: group.row.debit || "",
        credit: group.row.credit || "",
        balance: group.row.closing,
        rowKind: "subtotal",
      });
    }
  } else {
    for (const line of input.lines) rows.push(lineRow(line));
  }
  const beforeSections: ReportSection[] = [];
  if (sub?.mode === "summary") {
    const total = subAccountTotals(sub.rows, sub.unassigned);
    beforeSections.push({
      title: "Sub-accounts",
      note: "Customers / vendors behind this account. Opening, debit, credit and closing add up to the account.",
      columns: [
        { key: "name", label: "Name" },
        { key: "opening", label: "Opening", numeric: true },
        { key: "debit", label: "Debit", numeric: true },
        { key: "credit", label: "Credit", numeric: true },
        { key: "closing", label: "Closing", numeric: true },
      ],
      rows: [...sub.rows, ...(sub.unassigned ? [sub.unassigned] : [])].map((r) => ({
        name: r.name, opening: r.opening, debit: r.debit || "", credit: r.credit || "", closing: r.closing,
      })),
      totals: { name: "Total", opening: total.opening, debit: total.debit, credit: total.credit, closing: total.closing },
    });
  }
  const tiles: ReportTile[] = [
    { label: "Opening balance", value: input.opening, money: true },
    { label: "Total debit", value: debit, money: true },
    { label: "Total credit", value: credit, money: true },
    { label: "Closing balance", value: input.closing, money: true },
  ];
  return {
    title: input.title,
    basis: input.basis ?? "Party statement. Balances follow the party, not the general-ledger side.",
    company: input.company,
    from: input.from,
    to: input.to,
    currency,
    identity: identity.map(([label, value]) => ({ label, value })),
    columns,
    rows,
    totals: { ...(labelId ? { [rowKeyOf(labelId)]: "Closing balance" } : {}), balance: input.closing },
    generatedAt: input.generatedAt,
    reportKey,
    tiles,
    printedBy: input.printedBy,
    ...(beforeSections.length ? { beforeSections } : {}),
  };
}

export function statementDocumentHtml(input: StatementInput): string {
  return platformDocumentHtml(statementDocument(input), input.design ?? activeReportDesign());
}

/** On-screen copy (carries its own style rules). */
export function reportArticleHtml(doc: ReportDocument, design: ReportDesign = activeReportDesign()): string {
  return platformArticleHtml(doc, design, { inlineCss: true });
}

export function reportDocumentHtml(doc: ReportDocument, design: ReportDesign = activeReportDesign()): string {
  return platformDocumentHtml(doc, design);
}
