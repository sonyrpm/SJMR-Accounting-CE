/**
 * Fix 756: Customer ageing and Vendor ageing. Pure rules: open documents (the same rows as the due lists) are put in
 * age bands per customer or vendor. Nothing is read from the database here.
 *
 * Age = days from the reference date to the "as at" date. The reference date is the document's due date (when the
 * documents have one saved) or the document date. Balances are the CURRENT outstanding of each document: a past "as at"
 * date is not rebuilt (that would need every payment's date), so the report always runs as at today.
 */
import { money } from "@/lib/money";
import type { DueDoc } from "@/lib/due-report";

export type AgeBasis = "due" | "document";
export type AgeSort = "name" | "total" | "oldest";

export const AGE_BANDS = ["current", "d30", "d60", "d90", "over90"] as const;
export type AgeBand = (typeof AGE_BANDS)[number];
export const AGE_LABELS: Record<AgeBand, string> = {
  current: "Current",
  d30: "1-30 days",
  d60: "31-60 days",
  d90: "61-90 days",
  over90: "Over 90 days",
};

export type AgeingInput = { asOf: string; basis: AgeBasis; q?: string; sort?: AgeSort };

export type AgeingRow = {
  partyId: string;
  partyCode: string;
  partyName: string;
  current: number;
  d30: number;
  d60: number;
  d90: number;
  over90: number;
  total: number;
  /** Largest age in days among the party's open documents (0 when nothing is past due). */
  oldestDays: number;
  count: number;
};

export type AgeingReport = {
  asOf: string;
  basis: AgeBasis;
  rows: AgeingRow[];
  totals: Record<AgeBand, number> & { total: number; count: number };
  partyCount: number;
  documentCount: number;
  /** Documents that the due list also leaves out because they are over-settled (negative balance). */
  discrepancyCount: number;
  /** With basis "due": documents with no saved due date, aged from the document date instead. */
  fallbackCount: number;
  /** Everything that is not in the Current band. */
  overdue: number;
  overduePct: number;
  note: string;
};

function dayNumber(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000;
}

/** Whole days from `from` to `to` (negative when `from` is later). */
export function daysBetween(from: string, to: string): number {
  return Math.round(dayNumber(to) - dayNumber(from));
}

export function bandOfDays(days: number): AgeBand {
  if (days <= 0) return "current";
  if (days <= 30) return "d30";
  if (days <= 60) return "d60";
  if (days <= 90) return "d90";
  return "over90";
}

const emptyTotals = (): AgeingReport["totals"] => ({ current: 0, d30: 0, d60: 0, d90: 0, over90: 0, total: 0, count: 0 });

export function buildAgeing(docs: DueDoc[], input: AgeingInput): AgeingReport {
  const q = (input.q || "").trim().toLowerCase();
  const words = q ? q.split(/\s+/) : [];
  const byParty = new Map<string, AgeingRow>();
  let discrepancyCount = 0;
  let fallbackCount = 0;
  let documentCount = 0;
  for (const raw of docs) {
    const amount = money(raw.outstanding);
    if (amount < -0.009) {
      discrepancyCount += 1;
      continue;
    }
    if (amount <= 0.009) continue;
    if (words.length) {
      const hay = `${raw.partyCode} ${raw.partyName}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
    }
    let reference = raw.date;
    if (input.basis === "due") {
      if (raw.dueDate) reference = raw.dueDate;
      else fallbackCount += 1;
    }
    const days = daysBetween(reference, input.asOf);
    const band = bandOfDays(days);
    let row = byParty.get(raw.partyId);
    if (!row) {
      row = { partyId: raw.partyId, partyCode: raw.partyCode, partyName: raw.partyName, current: 0, d30: 0, d60: 0, d90: 0, over90: 0, total: 0, oldestDays: 0, count: 0 };
      byParty.set(raw.partyId, row);
    }
    row[band] = money(row[band] + amount);
    row.total = money(row.total + amount);
    row.count += 1;
    row.oldestDays = Math.max(row.oldestDays, days);
    documentCount += 1;
  }
  const rows = [...byParty.values()];
  const sort = input.sort || "name";
  rows.sort((a, b) => {
    if (sort === "total") return b.total - a.total || a.partyName.localeCompare(b.partyName);
    if (sort === "oldest") return b.oldestDays - a.oldestDays || a.partyName.localeCompare(b.partyName);
    return a.partyName.localeCompare(b.partyName) || a.partyId.localeCompare(b.partyId);
  });
  const totals = emptyTotals();
  for (const row of rows) {
    for (const b of AGE_BANDS) totals[b] = money(totals[b] + row[b]);
    totals.total = money(totals.total + row.total);
    totals.count += row.count;
  }
  const overdue = money(totals.total - totals.current);
  const note =
    input.basis === "due"
      ? `Aged from the due date${fallbackCount ? `; ${fallbackCount} document${fallbackCount === 1 ? " has" : "s have"} no due date and ${fallbackCount === 1 ? "is" : "are"} aged from the document date` : ""}.`
      : "Aged from the document date.";
  return {
    asOf: input.asOf,
    basis: input.basis,
    rows,
    totals,
    partyCount: rows.length,
    documentCount,
    discrepancyCount,
    fallbackCount,
    overdue,
    overduePct: totals.total > 0 ? Math.round((overdue / totals.total) * 1000) / 10 : 0,
    note,
  };
}
