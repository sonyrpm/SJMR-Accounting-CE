import { CHART_TREE, reportGroupFor, type ChartNode } from "./chart-setup.ts";
import { money } from "./money.ts";

/** Where a ledger prints. Group id decides this. The name and the code do not. */
export type ReportSection =
  | "revenue.operating"
  | "revenue.contra"
  | "cost.sales"
  | "expense.operating"
  | "income.other"
  | "asset.current"
  | "asset.noncurrent"
  | "asset.other"
  | "liability.current"
  | "liability.noncurrent"
  | "equity"
  | "unclassified";

const GROUP_SECTION: Record<string, ReportSection> = {
  "income.sales": "revenue.operating",
  "income.other": "income.other",
  "expense.purchase": "cost.sales",
  "expense.direct": "cost.sales",
  "expense.indirect": "expense.operating",
  "expense.other": "expense.operating",
  "asset.fixed": "asset.noncurrent",
  "asset.current.cash": "asset.current",
  "asset.current.receivable": "asset.current",
  "asset.current.tax": "asset.current",
  "asset.current.inventory": "asset.current",
  "asset.current.other": "asset.current",
  "asset.other": "asset.other",
  "equity.capital": "equity",
  "equity.other": "equity",
  "liability.current.payable": "liability.current",
  "liability.current.tax": "liability.current",
  "liability.current.other": "liability.current",
  "liability.long": "liability.noncurrent",
  "liability.other": "liability.current",
};

const PNL_OVERRIDE: Record<string, ReportSection> = {
  operating_revenue: "revenue.operating",
  contra_revenue: "revenue.contra",
  other_income: "income.other",
  cost_of_sales: "cost.sales",
  operating_expense: "expense.operating",
};

function findNode(id: string, nodes: ChartNode[] = CHART_TREE): ChartNode | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.children) {
      const found = findNode(id, node.children);
      if (found) return found;
    }
  }
  return undefined;
}

export function groupLabel(groupId: string) {
  return findNode(groupId)?.label || "";
}

export function groupNormal(groupId: string) {
  return findNode(groupId)?.normal || "";
}

export function groupFitsType(groupId: string, type: string) {
  const normal = groupNormal(groupId);
  return Boolean(normal) && normal === String(type || "").toUpperCase();
}

function band(section: ReportSection) {
  if (section === "revenue.operating" || section === "revenue.contra") return "trading-revenue";
  if (section === "cost.sales") return "trading-cost";
  if (section === "income.other") return "below-income";
  if (section === "expense.operating") return "below-expense";
  return section;
}

export function placementLabel(section: ReportSection, groupId: string) {
  const group = groupLabel(groupId) || "Account";
  if (section === "revenue.contra") return "P&L → Less: sales discounts → Before gross profit";
  if (section === "revenue.operating" || section === "cost.sales") return `P&L → ${group} → Before gross profit`;
  if (section === "expense.operating" || section === "income.other") return `P&L → ${group} → After gross profit`;
  if (section === "asset.current") return `Balance sheet → Current assets → ${group}`;
  if (section === "asset.noncurrent") return `Balance sheet → Non-current assets → ${group}`;
  if (section === "asset.other") return `Balance sheet → Other assets → ${group}`;
  if (section === "liability.current") return `Balance sheet → Current liabilities → ${group}`;
  if (section === "liability.noncurrent") return `Balance sheet → Non-current liabilities → ${group}`;
  if (section === "equity") return `Balance sheet → Equity → ${group}`;
  return "Unclassified — review required";
}

export type Placement = {
  section: ReportSection;
  groupId: string;
  reason: string;
  conflict: boolean;
  label: string;
  beforeGross: boolean;
};

export function resolvePlacement(input: {
  code: string;
  type: string;
  reportGroup?: string | null;
  pnlGroup?: string | null;
  retainOverride?: boolean;
}): Placement {
  const type = String(input.type || "").toUpperCase();
  const requested = String(input.reportGroup || "").trim();
  let groupId = "";
  let reason: string;
  if (requested && groupFitsType(requested, type) && GROUP_SECTION[requested]) {
    groupId = requested;
    reason = "saved group";
  } else if (requested && !groupFitsType(requested, type)) {
    reason = "saved group does not match the account type";
  } else {
    const fallback = reportGroupFor(input.code, type);
    if (groupFitsType(fallback, type) && GROUP_SECTION[fallback]) {
      groupId = fallback;
      reason = requested ? "saved group is not a report head, so the default group is used" : "default group";
    } else {
      reason = "no compatible group";
    }
  }
  let section: ReportSection = groupId ? GROUP_SECTION[groupId] : "unclassified";
  const override = PNL_OVERRIDE[String(input.pnlGroup || "").trim()];
  let conflict = false;
  if (override) {
    const overrideFits = override === "revenue.contra"
      ? type === "REVENUE" || type === "EXPENSE"
      : override === "income.other" || override.startsWith("revenue")
        ? type === "REVENUE"
        : type === "EXPENSE";
    if (overrideFits && band(override) !== band(section)) {
      conflict = true;
      if (input.retainOverride) {
        section = override;
        reason = "kept presentation role";
      } else {
        reason = "group wins; a different presentation role was not kept";
      }
    } else if (overrideFits && override === "revenue.contra") {
      section = "revenue.contra";
      reason = "sales deduction on the sales head";
    }
  }
  if (!groupId && section === "unclassified") reason = reason || "no compatible group";
  return {
    section,
    groupId,
    reason,
    conflict,
    label: placementLabel(section, groupId),
    beforeGross: section === "revenue.operating" || section === "revenue.contra" || section === "cost.sales",
  };
}

export type ClassLine = {
  code: string;
  name: string;
  type: string;
  balance: number;
  reportGroup?: string | null;
  pnlGroup?: string | null;
  retainOverride?: boolean;
};

export type PresentedLine = ClassLine & { section: ReportSection; review: boolean };

export function presentStatement(lines: ClassLine[]) {
  const sales: PresentedLine[] = [];
  const contra: PresentedLine[] = [];
  const cogs: PresentedLine[] = [];
  const expenses: PresentedLine[] = [];
  const otherIncome: PresentedLine[] = [];
  const exceptions: Array<{ code: string; name: string; reason: string }> = [];
  for (const line of lines) {
    if (Math.abs(line.balance) <= 0.0001 && line.type !== "REVENUE" && line.type !== "EXPENSE") continue;
    const place = resolvePlacement({
      ...line,
      retainOverride: line.retainOverride ?? Boolean(String(line.pnlGroup || "").trim()),
    });
    const review = place.section === "unclassified" && (line.type === "REVENUE" || line.type === "EXPENSE");
    const row: PresentedLine = { ...line, section: place.section, review };
    if (place.section === "revenue.operating") sales.push(row);
    else if (place.section === "revenue.contra") contra.push(row);
    else if (place.section === "cost.sales") cogs.push(row);
    else if (place.section === "income.other") otherIncome.push(row);
    else if (place.section === "expense.operating") expenses.push(row);
    else if (line.type === "REVENUE" || line.type === "EXPENSE") {
      exceptions.push({ code: line.code, name: line.name, reason: place.reason || place.label });
      if (line.type === "REVENUE") otherIncome.push({ ...row, review: true });
      else expenses.push({ ...row, review: true });
    }
  }
  const contraEffect = contra.reduce((sum, row) => sum + (row.type === "EXPENSE" ? -row.balance : row.balance), 0);
  const salesTotal = money(sales.reduce((sum, row) => sum + row.balance, 0) + contraEffect);
  const cogsTotal = money(cogs.reduce((sum, row) => sum + row.balance, 0));
  const gross = money(salesTotal - cogsTotal);
  const expTotal = money(expenses.reduce((sum, row) => sum + row.balance, 0));
  const oth = money(otherIncome.reduce((sum, row) => sum + row.balance, 0));
  const net = money(gross + oth - expTotal);
  const typedNet = money(
    lines.filter((row) => row.type === "REVENUE").reduce((sum, row) => sum + row.balance, 0)
    - lines.filter((row) => row.type === "EXPENSE").reduce((sum, row) => sum + row.balance, 0),
  );
  return { sales, contra, cogs, expenses, otherIncome, exceptions, salesTotal, cogsTotal, gross, expTotal, oth, net, typedNet };
}
