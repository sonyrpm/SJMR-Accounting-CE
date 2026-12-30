import { money } from "@/lib/money";

export type DueDoc = {
  id: string;
  partyId: string;
  partyCode: string;
  partyName: string;
  number: string;
  numberMissing: boolean;
  date: string;
  dueDate: string | null;
  total: number;
  paid: number;
  credit: number;
  outstanding: number;
  status: string;
};

export type DueFilter = {
  partyIds?: string[];
  from?: string;
  to?: string;
  status?: "all" | "unpaid" | "partial";
  due?: "all" | "overdue" | "notyet";
  asOf?: string;
  q?: string;
};

export type DueGroup = {
  partyId: string;
  partyCode: string;
  partyName: string;
  rows: DueDoc[];
  count: number;
  total: number;
  paid: number;
  credit: number;
  outstanding: number;
};

export type DueReport = {
  groups: DueGroup[];
  partyCount: number;
  documentCount: number;
  outstanding: number;
  unknownDueCount: number;
  discrepancyCount: number;
  historical: false;
  basis: string;
};

function statusOf(row: DueDoc) {
  if (row.outstanding <= 0.009) return "settled";
  if (money(row.paid + row.credit) > 0.009) return "partial";
  return "unpaid";
}

export function groupDueReport(docs: DueDoc[], filter: DueFilter = {}, generatedAt = ""): DueReport {
  const parties = new Set((filter.partyIds || []).filter(Boolean));
  const q = (filter.q || "").trim().toLowerCase();
  const asOf = filter.asOf || generatedAt.slice(0, 10);
  let unknownDueCount = 0;
  let discrepancyCount = 0;
  const kept: DueDoc[] = [];
  for (const raw of docs) {
    const row = { ...raw, outstanding: money(raw.outstanding), total: money(raw.total), paid: money(raw.paid), credit: money(raw.credit) };
    if (row.outstanding < -0.009) {
      discrepancyCount += 1;
      continue;
    }
    if (row.outstanding <= 0.009) continue;
    if (parties.size && !parties.has(row.partyId)) continue;
    if (filter.from && row.date < filter.from) continue;
    if (filter.to && row.date > filter.to) continue;
    const kind = statusOf(row);
    if (filter.status === "unpaid" && kind !== "unpaid") continue;
    if (filter.status === "partial" && kind !== "partial") continue;
    const overdueKnown = Boolean(row.dueDate);
    if (!overdueKnown) unknownDueCount += 1;
    if (filter.due === "overdue") {
      if (!row.dueDate || !asOf || row.dueDate >= asOf) continue;
    } else if (filter.due === "notyet") {
      if (!row.dueDate || !asOf || row.dueDate < asOf) continue;
    }
    if (q) {
      const hay = `${row.number} ${row.partyCode} ${row.partyName} ${row.date} ${row.dueDate || ""}`.toLowerCase();
      if (!q.split(/\s+/).every((word) => hay.includes(word))) continue;
    }
    kept.push({ ...row, status: kind === "partial" ? "Partially Paid" : "Unpaid" });
  }
  kept.sort((a, b) => a.partyName.localeCompare(b.partyName) || a.date.localeCompare(b.date) || a.number.localeCompare(b.number) || a.id.localeCompare(b.id));
  const groups: DueGroup[] = [];
  for (const row of kept) {
    let group = groups.find((item) => item.partyId === row.partyId);
    if (!group) {
      group = { partyId: row.partyId, partyCode: row.partyCode, partyName: row.partyName, rows: [], count: 0, total: 0, paid: 0, credit: 0, outstanding: 0 };
      groups.push(group);
    }
    group.rows.push(row);
    group.count += 1;
    group.total = money(group.total + row.total);
    group.paid = money(group.paid + row.paid);
    group.credit = money(group.credit + row.credit);
    group.outstanding = money(group.outstanding + row.outstanding);
  }
  return {
    groups,
    partyCount: groups.length,
    documentCount: kept.length,
    outstanding: money(groups.reduce((sum, group) => sum + group.outstanding, 0)),
    unknownDueCount,
    discrepancyCount,
    historical: false,
    basis: generatedAt ? `Current outstanding as at ${generatedAt}` : "Current outstanding",
  };
}
