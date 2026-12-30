import { tablePack, type TableRow } from "@/lib/report-tables";
import type { StatementCompany } from "@/lib/report-platform";

/**
 * Fix 745: stock reports on the common report platform. The server gives positional text rows (headers + string cells);
 * this builder maps them to the column ids of the report's set in Settings > Report design, so print, PDF, Excel and
 * the screen show the columns the company chose. Quantities stay plain numbers, amounts follow the design's number format.
 */
export type StockReportData = { kind?: string; note: string; headers: string[]; rows: string[][]; count: number };

type Kind = "t" | "d" | "m" | "q";
const LAYOUTS: Record<string, Array<[string, Kind]>> = {
  summary: [["code", "t"], ["name", "t"], ["category", "t"], ["qty", "q"], ["value", "m"], ["cost", "q"]],
  valuation: [["code", "t"], ["name", "t"], ["category", "t"], ["qty", "q"], ["value", "m"], ["cost", "q"]],
  ledger: [["date", "d"], ["source", "t"], ["in", "q"], ["out", "q"], ["cost", "m"], ["balQty", "q"], ["balValue", "m"]],
  layers: [["item", "t"], ["date", "d"], ["source", "t"], ["left", "q"], ["unitCost", "q"], ["value", "m"]],
  average: [["date", "d"], ["item", "t"], ["qty", "q"], ["average", "q"], ["source", "t"]],
  profit: [["code", "t"], ["name", "t"], ["soldQty", "q"], ["sales", "m"], ["cogs", "m"], ["gross", "m"]],
  moves: [["date", "d"], ["item", "t"], ["type", "t"], ["qty", "q"], ["cost", "m"], ["ref", "t"]],
  age: [["item", "t"], ["bucket", "t"], ["qty", "q"], ["value", "m"], ["basis", "t"]],
  low: [["code", "t"], ["name", "t"], ["onHand", "q"], ["min", "q"], ["short", "q"]],
  reconcile: [["bridge", "t"], ["amount", "m"]],
  detail: [["code", "t"], ["item", "t"], ["unit", "t"], ["opening", "q"], ["qtyIn", "q"], ["buy", "m"], ["qtyOut", "q"], ["sell", "m"], ["closing", "q"]],
  party: [["party", "t"], ["type", "t"], ["code", "t"], ["item", "t"], ["soldQty", "q"], ["sell", "m"], ["boughtQty", "q"], ["buy", "m"]],
  adjustments: [["ref", "t"], ["date", "d"], ["purpose", "t"], ["item", "t"], ["unit", "t"], ["entered", "q"], ["base", "q"], ["qtyValue", "m"], ["residual", "m"], ["account", "t"], ["status", "t"]],
};

/** Report key in Settings > Report design for a stock report kind ("summary", "adjustments", ...). */
export const stockReportKey = (kind: string) => `stock-${kind}`;

export function stockLayoutKinds(): string[] {
  return Object.keys(LAYOUTS);
}

const FOUR = new Set(["cost", "unitCost", "average"]);
const asValue = (cell: string, kind: Kind): string | number => {
  if (kind === "t" || kind === "d") return cell;
  if (cell === "" || cell == null) return "";
  const n = Number(cell);
  return Number.isFinite(n) ? n : cell;
};

export function stockReportPack(kind: string, data: StockReportData, from: string, to: string, currency: string, company: StatementCompany = {}) {
  const layout = LAYOUTS[kind] ?? LAYOUTS.summary!;
  const title = stockTitle(kind);
  const rows: TableRow[] = data.rows.map((cells) => {
    const row: TableRow = {};
    layout.forEach(([id, k], i) => { row[id] = asValue(cells[i] ?? "", k); });
    return row;
  });
  // print: a quantity as a plain number, a unit cost or average with its 4 decimals; Excel keeps the number
  const printCell: Record<string, (value: string | number | null | undefined) => string | number> = {};
  for (const [id, k] of layout) {
    if (k !== "q") continue;
    printCell[id] = FOUR.has(id) ? (value) => (typeof value === "number" ? value.toFixed(4) : value == null ? "" : String(value)) : (value) => (value == null ? "" : String(value));
  }
  const pack = tablePack({
    reportKey: stockReportKey(kind),
    title,
    basis: data.note,
    from,
    to,
    company,
    currency,
    rows,
    tiles: [{ label: "Rows", value: String(data.count) }],
    printCell,
    excel: { name: title.slice(0, 31), title, subtitle: data.note, file: `stock-${kind}-${from}-${to}` },
  });
  return pack;
}

const TITLES: Record<string, string> = {
  summary: "Stock summary",
  valuation: "Stock valuation",
  ledger: "Stock ledger",
  layers: "Stock layers (FIFO)",
  average: "Moving average history",
  profit: "Stock profit by item",
  moves: "Stock movements",
  age: "Stock age",
  low: "Low stock",
  reconcile: "Stock to ledger check",
  detail: "Stock detail",
  party: "Item report by party",
  adjustments: "Inventory adjustment report",
};
export const stockTitle = (kind: string) => TITLES[kind] ?? "Stock report";
