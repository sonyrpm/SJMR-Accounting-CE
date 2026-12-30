// Fix 444: "Show stock workings" on the Profit and loss report.
// SJMR posts the cost of each sale when it is made, so the P&L shows Cost of Goods Sold and no Closing stock line.
// These workings explain the same figure the periodic way (Opening + Purchases - Closing = Stock used), worked out
// from the Inventory account itself, so they always agree with the books. Display only: nothing is posted.
import { money } from "./money.ts";

export type StockWorkingLine = {
  voucherId: string;
  date: string;
  sourceType: string;
  code: string;
  name: string;
  debit: number;
  credit: number;
};

export type StockWorkings = {
  opening: number;
  purchases: number;
  closing: number;
  used: number;
  inCogs: number;
  toOther: Array<{ code: string; name: string; amount: number }>;
  /** cost accounts that stock was issued to (normally 12000 Cost of Goods Sold); shown as the workings */
  cogsAccounts: string[];
};

/** Purchase bills and debit notes bring stock in (or send it back); everything else that moves stock "uses" it. */
const PURCHASE_SOURCES = new Set(["purchase", "debitnote", "debit note", "purchase bill"]);

export function buildStockWorkings(
  lines: StockWorkingLine[],
  inventoryCodes: Set<string>,
  cogsCodes: Set<string>,
  from: string,
  to: string,
): StockWorkings | null {
  if (!inventoryCodes.size) return null;
  let opening = 0;
  let closing = 0;
  const vouchers = new Map<string, StockWorkingLine[]>();
  for (const line of lines) {
    const day = line.date.slice(0, 10);
    if (day > to) continue;
    if (inventoryCodes.has(line.code)) {
      const move = line.debit - line.credit;
      closing += move;
      if (day < from) opening += move;
    }
    if (day >= from) {
      const list = vouchers.get(line.voucherId) || [];
      list.push(line);
      vouchers.set(line.voucherId, list);
    }
  }
  let purchases = 0;
  let inCogs = 0;
  const hit = new Set<string>();
  const other = new Map<string, { code: string; name: string; amount: number }>();
  for (const list of vouchers.values()) {
    const stockIn = list.filter((l) => inventoryCodes.has(l.code)).reduce((sum, l) => sum + l.debit - l.credit, 0);
    if (Math.abs(stockIn) < 0.0005) continue;
    const source = list[0].sourceType.trim().toLowerCase();
    // Fix 932: the later cost correction of goods sent back to a vendor (no cost-of-sales line) belongs with its debit note.
    if (PURCHASE_SOURCES.has(source) || (source === "costreconciliation" && !list.some((l) => cogsCodes.has(l.code)))) {
      purchases += stockIn;
      continue;
    }
    const used = -stockIn;
    const costLines = list.filter((l) => cogsCodes.has(l.code));
    if (costLines.length) {
      for (const l of costLines) hit.add(l.code);
      inCogs += used;
      continue;
    }
    // the other side of a stock adjustment / write-off: the biggest line that is not stock
    const counter = list
      .filter((l) => !inventoryCodes.has(l.code))
      .sort((a, b) => Math.abs(b.debit - b.credit) - Math.abs(a.debit - a.credit))[0];
    const key = counter?.code || "";
    const row = other.get(key) || { code: key, name: counter?.name || "Other", amount: 0 };
    row.amount += used;
    other.set(key, row);
  }
  const toOther = [...other.values()]
    .map((row) => ({ ...row, amount: money(row.amount) }))
    .filter((row) => Math.abs(row.amount) > 0.004)
    .sort((a, b) => a.code.localeCompare(b.code));
  const o = money(opening);
  const p = money(purchases);
  const c = money(closing);
  return { opening: o, purchases: p, closing: c, used: money(o + p - c), inCogs: money(inCogs), toOther, cogsAccounts: [...hit].sort() };
}

export type WorkingRow = { key: string; label: string; amount: number; total?: boolean };

/** Rows that replace the cost-of-goods account(s) in the P&L. They add up to exactly what those accounts show. */
export function stockWorkingRows(w: StockWorkings, cogsBalance: number): WorkingRow[] {
  const rows: WorkingRow[] = [
    { key: "sw-open", label: "Opening stock", amount: w.opening },
    { key: "sw-buy", label: "Add: Purchases (into stock)", amount: w.purchases },
    { key: "sw-close", label: "Less: Closing stock", amount: -w.closing },
    { key: "sw-used", label: "Stock used", amount: w.used, total: true },
  ];
  for (const o of w.toOther) rows.push({ key: `sw-other-${o.code}`, label: `Less: stock used, posted to ${o.code ? `${o.code} ` : ""}${o.name}`, amount: -o.amount });
  const rest = money(cogsBalance - (w.used - w.toOther.reduce((s, o) => s + o.amount, 0)));
  if (Math.abs(rest) > 0.004) rows.push({ key: "sw-rest", label: "Other cost of goods sold entries", amount: rest });
  return rows;
}
