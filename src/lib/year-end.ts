import { money, moneyHalfUnit } from "@/lib/money";
export type FiscalConfig = {
  enabled: boolean;
  confirmed: boolean;
  start_month: number;
  start_day: number;
  first_date: string | null;
  equity_code: string;
};
export type FiscalPeriod = { start: string; end: string };
export type ClosingBalance = {
  code: string;
  name: string;
  type: string;
  debit: number;
  credit: number;
};
export const SYSTEM_CLOSE_SOURCES = new Set([
  "YEAR_END_CLOSE",
  "YEAR_END_REOPEN",
]);
export function isoDay(value: unknown): string {
  const v = (
    value instanceof Date ? value.toISOString() : String(value ?? "")
  ).slice(0, 10);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(v) ||
    !Number.isFinite(Date.parse(v + "T00:00:00Z")) ||
    new Date(v + "T00:00:00Z").toISOString().slice(0, 10) !== v
  )
    throw new Error("Choose a valid accounting date.");
  return v;
}
function anchor(year: number, config: FiscalConfig) {
  const d = `${year}-${String(config.start_month).padStart(2, "0")}-${String(config.start_day).padStart(2, "0")}`;
  return isoDay(d);
}
export function previousDay(day: string) {
  return new Date(Date.parse(isoDay(day) + "T00:00:00Z") - 86400000)
    .toISOString()
    .slice(0, 10);
}
export function fiscalPeriod(day: string, c: FiscalConfig): FiscalPeriod {
  day = isoDay(day);
  if (!c.confirmed || !c.first_date)
    throw new Error("Confirm the company financial calendar first.");
  const first = isoDay(c.first_date);
  if (day < first)
    throw new Error("Date precedes the confirmed first accounting date.");
  let year = Number(day.slice(0, 4));
  if (day < anchor(year, c)) year--;
  return {
    start: [anchor(year, c), first].sort().at(-1)!,
    end: previousDay(anchor(year + 1, c)),
  };
}
export function fiscalPeriods(
  c: FiscalConfig,
  through: string,
): FiscalPeriod[] {
  if (!c.confirmed || !c.first_date) return [];
  const out: FiscalPeriod[] = [];
  let day = isoDay(c.first_date);
  while (day <= through) {
    if (out.length > 500)
      throw new Error("Financial calendar exceeds 500 years.");
    const p = fiscalPeriod(day, c);
    out.push(p);
    day = new Date(Date.parse(p.end + "T00:00:00Z") + 86400000)
      .toISOString()
      .slice(0, 10);
  }
  return out;
}
export function closingLines(balances: ClosingBalance[], equityCode: string) {
  const lines: {
    code: string;
    debit: number;
    credit: number;
    narration: string;
  }[] = [];
  for (const a of balances) {
    if (a.type !== "REVENUE" && a.type !== "EXPENSE") continue;
    const net = money(Number(a.debit) - Number(a.credit));
    if (Math.abs(net) < moneyHalfUnit()) continue;
    lines.push({
      code: a.code,
      debit: net < 0 ? money(-net) : 0,
      credit: net > 0 ? net : 0,
      narration: "Year-end income / expense transfer",
    });
  }
  const difference = money(lines.reduce((s, l) => s + l.debit - l.credit, 0));
  if (difference)
    lines.push({
      code: equityCode,
      debit: difference < 0 ? money(-difference) : 0,
      credit: difference > 0 ? difference : 0,
      narration: "Accumulated profit / loss",
    });
  return { lines, profit: difference };
}
/** Signed debit adjustment to actual ledger openings; never written to the books. */
export function carryForwardBridge(
  balances: ClosingBalance[],
  equityCode: string,
) {
  const bridge = balances
    .filter(
      (a) =>
        (a.type === "REVENUE" || a.type === "EXPENSE") &&
        Math.abs(money(a.debit - a.credit)) >= moneyHalfUnit(),
    )
    .map((a) => ({
      code: a.code,
      name: a.name,
      type: a.type,
      adjustment: money(a.credit - a.debit),
    }));
  const net = money(bridge.reduce((s, a) => s + a.adjustment, 0));
  if (net)
    bridge.push({
      code: equityCode,
      name: "Provisional prior-year profit/loss carry-forward",
      type: "EQUITY",
      adjustment: money(-net),
    });
  return bridge;
}
