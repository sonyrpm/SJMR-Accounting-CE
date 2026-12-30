/**
 * Fix 758: Sales analysis and Purchase analysis (by customer or vendor, item, month, sales person) with Top-N.
 * Pure rules: the server gives one grouped row per customer, item or month; this file adds the notes, the share, the order,
 * the Top-N cut and the totals. Amounts are without tax unless the column says otherwise.
 */
import { money } from "@/lib/money";

export type AnalysisSide = "sales" | "purchases";
export type AnalysisBy = "party" | "item" | "month" | "person";
export type AnalysisOrder = "largest" | "name";

/** One group as read from the books (documents of the period; credit / debit notes of the period kept apart). */
export type RawGroup = {
  key: string;
  code: string;
  name: string;
  docs: number;
  qty: number;
  net: number;
  tax: number;
  total: number;
  /** credit notes (sales) or debit notes (purchases) of the period, without tax, as a positive amount */
  notes: number;
};

export type AnalysisRow = RawGroup & {
  /** net less notes */
  netAfter: number;
  /** share of the grand total of `netAfter`, in percent (1 decimal); null when the grand total is nil */
  share: number | null;
  rank?: number;
  /** a row that gathers the groups left out of a Top-N */
  others?: boolean;
};

export type AnalysisInput = {
  groups: RawGroup[];
  /** only for the item view: the document discount and the notes that belong to no item, so the total ties to the documents */
  unallocated?: { discount: number; notes: number };
  order?: AnalysisOrder;
  /** 0 or empty = every group */
  top?: number;
};

export type Analysis = {
  rows: AnalysisRow[];
  totals: { docs: number; qty: number; net: number; tax: number; total: number; notes: number; netAfter: number };
  groupCount: number;
  shownCount: number;
  top: number;
};

const sum = (rows: RawGroup[], pick: (r: RawGroup) => number) => money(rows.reduce((n, r) => n + pick(r), 0));

export function buildAnalysis(input: AnalysisInput): Analysis {
  const base = input.groups.map((g) => ({ ...g, net: money(g.net), tax: money(g.tax), total: money(g.total), notes: money(g.notes), qty: Math.round(g.qty * 10000) / 10000 }));
  const rows: AnalysisRow[] = base.map((g) => ({ ...g, netAfter: money(g.net - g.notes), share: null }));
  if (input.unallocated) {
    const { discount, notes } = input.unallocated;
    if (Math.abs(discount) > 0.004) rows.push({ key: "~discount", code: "", name: "Discount on documents (not by item)", docs: 0, qty: 0, net: money(-discount), tax: 0, total: 0, notes: 0, netAfter: money(-discount), share: null });
    if (Math.abs(notes) > 0.004) rows.push({ key: "~notes", code: "", name: "Credit / debit notes (not by item)", docs: 0, qty: 0, net: 0, tax: 0, total: 0, notes: money(notes), netAfter: money(-notes), share: null });
  }
  const loose = rows.filter((r) => r.key.startsWith("~"));
  const real = rows.filter((r) => !r.key.startsWith("~"));
  const order = input.order || "largest";
  real.sort((a, b) => (order === "name" ? a.name.localeCompare(b.name) || a.key.localeCompare(b.key) : b.netAfter - a.netAfter || a.name.localeCompare(b.name)));
  const top = Math.max(0, Math.floor(Number(input.top) || 0));
  let shown = real;
  const out: AnalysisRow[] = [];
  if (top > 0 && real.length > top) {
    // the Top-N is always cut by size, whatever the order of the list
    const bySize = [...real].sort((a, b) => b.netAfter - a.netAfter || a.name.localeCompare(b.name));
    const keep = new Set(bySize.slice(0, top).map((r) => r.key));
    shown = real.filter((r) => keep.has(r.key));
    const rest = real.filter((r) => !keep.has(r.key));
    out.push(...shown);
    const o = {
      key: "~others", code: "", name: `Others (${rest.length})`, docs: rest.reduce((n, r) => n + r.docs, 0), qty: 0,
      net: sum(rest, (r) => r.net), tax: sum(rest, (r) => r.tax), total: sum(rest, (r) => r.total), notes: sum(rest, (r) => r.notes), netAfter: 0, share: null as number | null, others: true,
    };
    o.netAfter = money(o.net - o.notes);
    out.push(o as AnalysisRow);
  } else out.push(...real);
  out.push(...loose);
  const all = rows;
  const totals = {
    docs: all.reduce((n, r) => n + r.docs, 0),
    qty: Math.round(all.reduce((n, r) => n + r.qty, 0) * 10000) / 10000,
    net: sum(all, (r) => r.net),
    tax: sum(all, (r) => r.tax),
    total: sum(all, (r) => r.total),
    notes: sum(all, (r) => r.notes),
    netAfter: money(all.reduce((n, r) => n + r.netAfter, 0)),
  };
  let rank = 0;
  for (const r of out) {
    r.share = Math.abs(totals.netAfter) > 0.004 ? Math.round((r.netAfter / totals.netAfter) * 1000) / 10 : null;
    if (!r.key.startsWith("~")) r.rank = ++rank;
  }
  return { rows: out, totals, groupCount: real.length, shownCount: shown.length, top };
}

export function monthName(ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  if (!m) return ym;
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${names[Number(m[2]) - 1]} ${m[1]}`;
}
