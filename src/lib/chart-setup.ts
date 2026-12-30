export type ChartNode = { id: string; label: string; normal: "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE"; children?: ChartNode[] };

export const CHART_TREE: ChartNode[] = [
  {
    id: "assets",
    label: "Assets",
    normal: "ASSET",
    children: [
      { id: "asset.fixed", label: "Fixed Assets", normal: "ASSET" },
      {
        id: "asset.current",
        label: "Current Assets",
        normal: "ASSET",
        children: [
          { id: "asset.current.cash", label: "Cash & Bank", normal: "ASSET" },
          { id: "asset.current.receivable", label: "Receivables", normal: "ASSET" },
          { id: "asset.current.tax", label: "Input Duties & Taxes", normal: "ASSET" },
          { id: "asset.current.inventory", label: "Inventory", normal: "ASSET" },
          { id: "asset.current.other", label: "Other Current Assets", normal: "ASSET" },
        ],
      },
      { id: "asset.other", label: "Other Assets", normal: "ASSET" },
    ],
  },
  {
    id: "equity-liability",
    label: "Equity & Liabilities",
    normal: "LIABILITY",
    children: [
      { id: "equity.capital", label: "Capital", normal: "EQUITY" },
      { id: "equity.other", label: "Other Equity", normal: "EQUITY" },
      {
        id: "liability.current",
        label: "Current Liabilities",
        normal: "LIABILITY",
        children: [
          { id: "liability.current.payable", label: "Payables", normal: "LIABILITY" },
          { id: "liability.current.tax", label: "Outward Duties & Taxes", normal: "LIABILITY" },
          { id: "liability.current.other", label: "Other Current Liabilities", normal: "LIABILITY" },
        ],
      },
      { id: "liability.long", label: "Long-term Liabilities", normal: "LIABILITY" },
      { id: "liability.other", label: "Other Liabilities", normal: "LIABILITY" },
    ],
  },
  {
    id: "income",
    label: "Income",
    normal: "REVENUE",
    children: [
      { id: "income.sales", label: "Sales Accounts", normal: "REVENUE" },
      { id: "income.other", label: "Other Income", normal: "REVENUE" },
    ],
  },
  {
    id: "expenses",
    label: "Expenses",
    normal: "EXPENSE",
    children: [
      { id: "expense.purchase", label: "Purchase Accounts", normal: "EXPENSE" },
      { id: "expense.direct", label: "Direct Expenses", normal: "EXPENSE" },
      { id: "expense.indirect", label: "Indirect Expenses", normal: "EXPENSE" },
      { id: "expense.other", label: "Other Expenses", normal: "EXPENSE" },
    ],
  },
];

const GROUP_BY_CODE: Record<string, string> = {
  "1000": "asset.current.cash",
  "1001": "asset.current.cash",
  "1002": "asset.current.cash",
  "1003": "asset.current.cash",
  "1004": "asset.current.cash",
  "1006": "asset.current.cash",
  "1007": "asset.current.cash",
  "1005": "asset.current.receivable",
  "2000": "asset.current.receivable",
  "2001": "asset.current.receivable",
  "2010": "asset.current.tax",
  "3000": "asset.current.inventory",
  "4000": "asset.fixed",
  "4001": "asset.fixed",
  "4002": "asset.fixed",
  "4003": "asset.fixed",
  "4004": "asset.fixed",
  "9000": "equity.capital",
  "9000-1": "equity.capital",
  "9001": "equity.capital",
  "9002": "equity.capital",
  "9003": "equity.capital",
  "9004": "equity.capital",
  "9005": "equity.capital",
  "9006": "equity.capital",
  "9007": "equity.capital",
  "5000": "liability.current.payable",
  "5001": "liability.current.payable",
  "6000": "liability.current.payable",
  "6003": "liability.current.payable",
  "6004": "liability.current.payable",
  "6014": "liability.current.tax",
  "6015": "liability.current.tax",
  "7000": "liability.long",
  "10000": "income.sales",
  "10001": "income.sales",
  "10006": "income.sales",
  "10007": "income.sales",
  "10002": "income.other",
  "10003": "income.other",
  "10004": "income.other",
  "10005": "income.other",
  "12000": "expense.purchase",
  "12001": "expense.purchase",
  "12002": "expense.purchase",
  "12003": "expense.purchase",
  "11023": "expense.direct",
};

const INDIRECT = new Set([
  "11000", "11001", "11002", "11003", "11004", "11005", "11006", "11007", "11008", "11009", "11010", "11011", "11012",
  "11013", "11014", "11016", "11017", "11018", "11019", "11020", "11021", "11022", "11024", "11025", "11026", "11028",
  "11045", "11046",
]);

export const CONDITIONAL_RENAMES = [
  { code: "11012", from: "fees", to: "Fees and Pass" },
  { code: "2010", from: "vat tax (receivable)", to: "VAT (Receivable)" },
  { code: "6014", from: "fta - vat payable", to: "VAT (PAYABLE)" },
];

export const ADDED_ACCOUNTS = [
  { name: "Maintenance & Repair -Vehicles", type: "EXPENSE", group: "expense.indirect", preferred: ["11022", "11029", "11030", "11031", "11038"] },
  { name: "Pump Repair Charges", type: "EXPENSE", group: "expense.direct", preferred: ["11023", "11032", "11033", "11034", "11039"] },
  { name: "Vehicle Renewal Expenses-Govt", type: "EXPENSE", group: "expense.indirect", preferred: ["11026", "11035", "11036", "11037", "11040"] },
  { name: "Federal Tax Authority - Payable", type: "LIABILITY", group: "liability.current.tax", preferred: ["6015", "6016", "6017", "6018", "6019"] },
];

/** `extra` is a pack's own groups for its tax accounts (code to group); the shared table is used first. */
export function reportGroupFor(code: string, type: string, extra?: Record<string, string>) {
  if (GROUP_BY_CODE[code]) return GROUP_BY_CODE[code];
  if (extra?.[code]) return extra[code];
  if (INDIRECT.has(code)) return "expense.indirect";
  const kind = type.toUpperCase();
  if (kind === "ASSET") return "asset.other";
  if (kind === "LIABILITY") return "liability.other";
  if (kind === "EQUITY") return "equity.other";
  if (kind === "REVENUE") return "income.other";
  return "expense.other";
}

export function leafGroups() {
  const out: Array<{ id: string; label: string }> = [];
  const walk = (nodes: ChartNode[], prefix: string) => {
    for (const node of nodes) {
      const label = prefix ? `${prefix} / ${node.label}` : node.label;
      if (node.children?.length) walk(node.children, label);
      else out.push({ id: node.id, label });
    }
  };
  walk(CHART_TREE, "");
  return out;
}

export function chooseAccountCode(used: Set<string>, preferred: string[]) {
  for (const code of preferred) if (!used.has(code)) return code;
  return "";
}

export function renameDecision(current: string, from: string, to: string) {
  const name = current.trim().toLowerCase();
  if (name === to.trim().toLowerCase()) return "already" as const;
  if (name === from) return "rename" as const;
  return "keep" as const;
}

export function balanceSide(type: string, balance: number) {
  const debitNormal = type === "ASSET" || type === "EXPENSE";
  if (Math.abs(balance) < 0.005) return { amount: 0, side: debitNormal ? "Dr" as const : "Cr" as const };
  if (balance >= 0) return { amount: balance, side: debitNormal ? "Dr" as const : "Cr" as const };
  return { amount: -balance, side: debitNormal ? "Cr" as const : "Dr" as const };
}
