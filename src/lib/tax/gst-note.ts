/**
 * India GST (Fix 89): the tax of a credit / debit note, worked out by rate group.
 * A note has no lines of its own. Its amount (tax inclusive) is shared over the rate groups of the linked document (or over
 * the returned lines when they are sent), and each group's tax is split by the same rule the document was taxed with:
 * IGST alone, or CGST + SGST (or UTGST) in equal halves. A group's tax is an even number of minor units on an intra-state
 * note, so CGST and SGST are always equal. Pure: no database, no screen.
 */
import { moneyDecimals } from "../money.ts";
import { allocateByWeights } from "./gst-split.ts";

export type NoteLine = { invoiceItemId?: string; itemId: string; quantity: number; taxable: number; tax: number; ratePct: number };
export type NoteMode = "inter" | "intra-sgst" | "intra-utgst";
export type NoteRow = { component: string; direction: "OUTPUT" | "INPUT"; rate: number; taxable: number; amount: number };
export type NotePlan = { vat: number; rows: NoteRow[]; basis: "lines" | "linked" | "rate" };

const unit = () => 10 ** moneyDecimals();
const toMinor = (n: number) => Math.round(n * unit() + (n >= 0 ? 1e-7 : -1e-7));
const fromMinor = (m: number) => m / unit();
const sameRate = (a: number, b: number) => Math.abs(a - b) < 0.0005;

type Group = { ratePct: number; gross: number };

function addGroup(groups: Group[], ratePct: number, gross: number) {
  const hit = groups.find((g) => sameRate(g.ratePct, ratePct));
  if (hit) hit.gross += gross;
  else groups.push({ ratePct, gross });
}

/** The rate groups of the returned lines: stored line figures x returned quantity / sold quantity. null when they cannot be matched. */
function returnedGroups(lines: NoteLine[], returned: { itemId: string; quantity: number; invoiceItemId?: string }[], amount: number): Group[] | null {
  if (!returned.length || !lines.length) return null;
  const left = lines.map((l) => ({ ...l, taken: 0 }));
  const groups: Group[] = [];
  let gross = 0;
  for (const row of returned) {
    let need = row.quantity;
    for (const line of left) {
      if (need <= 1e-9) break;
      if ((row.invoiceItemId ? line.invoiceItemId !== row.invoiceItemId : line.itemId !== row.itemId) || line.quantity <= 0) continue;
      const take = Math.min(need, line.quantity - line.taken);
      if (take <= 1e-9) continue;
      const part = ((line.taxable + line.tax) * take) / line.quantity;
      addGroup(groups, line.ratePct, part);
      gross += part;
      line.taken += take;
      need -= take;
    }
    if (need > 1e-9) return null; // more returned than was sold: do not guess
  }
  if (Math.abs(toMinor(gross) - toMinor(amount)) > returned.length) return null; // the amount is not these lines
  return groups;
}

/**
 * input.amount = the note's tax-inclusive amount; input.net = what the note's net must add up to (amount - tax - round-off share);
 * when net is not given it is amount - tax.
 */
export function planGstNote(input: {
  amount: number;
  net?: number;
  side: "sale" | "purchase";
  mode: NoteMode;
  linkedLines?: NoteLine[];
  returned?: { itemId: string; quantity: number; invoiceItemId?: string }[];
  defaultRatePct: number;
}): NotePlan {
  const direction = input.side === "sale" ? "OUTPUT" : "INPUT";
  const amountM = toMinor(input.amount);
  let basis: NotePlan["basis"] = "rate";
  let groups: Group[] = [];
  const lines = input.linkedLines || [];
  const byLines = returnedGroups(lines, input.returned || [], input.amount);
  if (byLines?.length) {
    groups = byLines;
    basis = "lines";
  } else if (lines.length) {
    for (const l of lines) addGroup(groups, l.ratePct, l.taxable + l.tax);
    basis = "linked";
  } else {
    groups = [{ ratePct: input.defaultRatePct, gross: input.amount }];
  }
  const grossM = allocateByWeights(fromMinor(amountM), groups.map((g) => g.gross)).map(toMinor);
  const taxM = groups.map((g, i) => {
    if (!(g.ratePct > 0) || grossM[i] <= 0) return 0;
    const exact = grossM[i] - grossM[i] / (1 + g.ratePct / 100);
    // intra-state: an even number of minor units, so the two halves are equal
    const tax = input.mode === "inter" ? Math.round(exact) : 2 * Math.round(exact / 2);
    return Math.min(tax, grossM[i]);
  });
  const taxableM = groups.map((_, i) => grossM[i] - taxM[i]);
  // the taxable values add up to the note's net (the round-off share is not taxed)
  const netM = input.net == null ? taxableM.reduce((a, t) => a + t, 0) : toMinor(input.net);
  const fitted = allocateByWeights(fromMinor(netM), taxableM.map((t) => Math.max(0, t))).map(toMinor);
  const rows: NoteRow[] = [];
  groups.forEach((g, i) => {
    if (taxM[i] <= 0) return;
    const taxable = fromMinor(fitted[i]);
    if (input.mode === "inter") rows.push({ component: "IGST", direction, rate: g.ratePct, taxable, amount: fromMinor(taxM[i]) });
    else {
      const half = fromMinor(taxM[i] / 2);
      const rate = Math.round((g.ratePct / 2) * 1000) / 1000;
      rows.push({ component: "CGST", direction, rate, taxable, amount: half });
      rows.push({ component: input.mode === "intra-utgst" ? "UTGST" : "SGST", direction, rate, taxable, amount: half });
    }
  });
  return { vat: fromMinor(taxM.reduce((a, t) => a + t, 0)), rows, basis };
}

/** The note's components added up per component (what the journal posts), from the detailed rows. */
export function totalsByComponent(rows: NoteRow[]): { component: string; direction: "OUTPUT" | "INPUT"; amount: number }[] {
  const out: { component: string; direction: "OUTPUT" | "INPUT"; amount: number }[] = [];
  const scale = unit();
  for (const r of rows) {
    const hit = out.find((o) => o.component === r.component && o.direction === r.direction);
    if (hit) hit.amount = Math.round((hit.amount + r.amount) * scale) / scale;
    else out.push({ component: r.component, direction: r.direction, amount: r.amount });
  }
  return out;
}
