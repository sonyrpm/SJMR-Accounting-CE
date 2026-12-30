/** Highest balance first. The same balance stays in name order. A credit or an advance (a minus) goes last. */
export function compareBalanceHigh(a: { name?: string; balance?: unknown }, b: { name?: string; balance?: unknown }): number {
  const aq = Number(a.balance) || 0;
  const bq = Number(b.balance) || 0;
  if (aq !== bq) return bq - aq;
  return String(a.name || "").localeCompare(String(b.name || ""), undefined, { sensitivity: "base" });
}
