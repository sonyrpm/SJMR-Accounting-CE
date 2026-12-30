/**
 * Fix 641: the tax report of a General company (any country): output tax on sales and input tax on bills by rate, credit and debit
 * notes taken off, reverse charge, input tax that is not recoverable shown apart, the net tax payable, the split by part (from the
 * part accounts of the ledger) and the sales and purchase registers. Pure: the server action reads the rows.
 */
import { money } from "./money.ts";
import { allocateByWeights } from "./tax/gst-split.ts";

export type GenRegisterRow = {
  kind: "invoice" | "credit-note" | "purchase" | "debit-note";
  id: string;
  date: string;
  no: string;
  party: string;
  taxNo: string;
  taxable: number;
  tax: number;
  total: number;
  vatKind: string;
  /** purchases and debit notes: false = input tax not recoverable (added to the cost) */
  recoverable: boolean;
  /** Fix 645: purchases and debit notes of which only part of the tax was recovered: the part that was not (in the cost). */
  notRecovered?: number;
  /** Fix 654: a credit / debit note: the invoice / bill it belongs to (its lines give the note's authority). */
  linkId?: string;
  /** Fix 654: the extra taxes inside `tax`, as the document saved them (base and amount). */
  /** Fix 956: `lines` = its amount on each line, in line order. */
  extras?: Array<{ name: string; base: number; amount: number; fixed?: boolean; lines?: number[] }>;
  /** Fix 654: set by the report when `tax` was cut to the recovered part (the extras are cut by the same share). */
  originalTax?: number;
};
/** Fix 646: `category` / `code` = the line's tax code (standard, reduced, zero, exempt, out_of_scope); absent = from the rate. */
export type GenLine = { docId: string; ratePct: number; amount: number; tax: number; category?: string; code?: string; authority?: string };
export type GenRateRow = { ratePct: number; taxable: number; tax: number; category?: string; code?: string; authority?: string; name?: string };
/** Fix 652: output and input tax per tax authority (from the lines' tax codes; codes without one = "No authority set"). */
export type GenAuthorityRow = { authority: string; output: number; input: number; net: number };
/** Fix 652: one document whose journal moved the tax accounts by another amount than the document's tax. */
export type GenDocDiff = { kind: GenRegisterRow["kind"]; id: string; no: string; date: string; expected: number; posted: number; diff: number; side: "output" | "input" };
/** Fix 652: the report against the ledger (live journals on every output / input tax account in the dates). */
export type GenReconcile = { ledgerOutput: number; ledgerInput: number; reportOutput: number; reportInput: number; otherOutput: number; otherInput: number; docs: GenDocDiff[] };
export type GenPosted = { id: string; output: number; input: number };
export type GenPartRow = { name: string; output: number; input: number; net: number };

export type GeneralTaxReport = {
  taxName: string;
  from: string;
  to: string;
  outputByRate: GenRateRow[];
  inputByRate: GenRateRow[];
  totals: {
    salesTaxable: number;
    outputTax: number;
    creditNoteTax: number;
    netOutput: number;
    purchaseTaxable: number;
    inputTax: number;
    debitNoteTax: number;
    reverseCharge: number;
    /** Fix 645: input tax recovered on reverse-charge bills (less than reverseCharge when only part is recovered). */
    reverseInput: number;
    netInput: number;
    notRecoverable: number;
    payable: number;
  };
  parts: GenPartRow[];
  byAuthority: GenAuthorityRow[];
  reconcile: GenReconcile | null;
  sales: GenRegisterRow[];
  purchases: GenRegisterRow[];
};

/**
 * Fix 654: the extra taxes of a document as counted in this report: a bill of which only part of the tax was recovered keeps the
 * same share of each extra tax (its journal posts that share).
 */
function docExtras(doc: GenRegisterRow): NonNullable<GenRegisterRow["extras"]> {
  const list = (doc.extras || []).filter((x) => x.amount > 0);
  if (!list.length) return [];
  const full = money(list.reduce((a, x) => a + x.amount, 0));
  if (doc.originalTax == null || doc.originalTax <= 0 || Math.abs(doc.originalTax - doc.tax) < 0.0001) return list;
  const scaled = allocateByWeights(money((full * doc.tax) / doc.originalTax), list.map((x) => x.amount));
  return list.map((x, i) => ({ ...x, amount: scaled[i] ?? 0 }));
}

/** Documents and their lines as rows per rate, category and code; a row with `name` is an extra tax. Also used by the tax return (Fix 958). */
export function byRate(docs: GenRegisterRow[], lines: GenLine[]): GenRateRow[] {
  const out = new Map<string, GenRateRow>();
  const docMap = new Map(docs.map((d) => [d.id, d]));
  const add = (ratePct: number, taxable: number, tax: number, category?: string, code?: string, authority?: string) => {
    const pct = Math.round(ratePct * 10000) / 10000;
    // Fix 646: one row per rate and category (a 0% zero-rated sale and a 0% exempt sale stay apart), with the tax code when one
    const cat = category || (pct > 0 ? "standard" : "zero");
    const key = `${pct}|${cat}|${code || ""}|${authority || ""}`;
    const row = out.get(key) || { ratePct: pct, taxable: 0, tax: 0, category: cat, ...(code ? { code } : {}), ...(authority ? { authority } : {}) };
    row.taxable = money(row.taxable + taxable);
    row.tax = money(row.tax + tax);
    out.set(key, row);
  };
  const extraRows = new Map<string, GenRateRow>();
  const addExtra = (name: string, base: number, tax: number) => {
    const row = extraRows.get(name) || { ratePct: 0, taxable: 0, tax: 0, category: "standard", name };
    row.taxable = money(row.taxable + base);
    row.tax = money(row.tax + tax);
    extraRows.set(name, row);
  };
  const seen = new Set<string>();
  // each document's lines by rate; the document's discount is shared over its lines by amount
  const grouped = new Map<string, GenLine[]>();
  for (const l of lines) if (docMap.has(l.docId)) grouped.set(l.docId, [...(grouped.get(l.docId) || []), l]);
  for (const [id, ls] of grouped) {
    const doc = docMap.get(id)!;
    // Fix 642: the document's own taxable value and tax are shared over its lines in whole minor units (the rows add up exactly)
    // Fix 654: the extra taxes inside the document's tax get rows of their own; the rate rows carry only the usual tax
    const extras = docExtras(doc);
    const extraTotal = money(extras.reduce((a, x) => a + x.amount, 0));
    const lineTax = ls.reduce((a, l) => a + Math.max(0, l.tax), 0);
    const taxable = allocateByWeights(doc.taxable, ls.map((l) => Math.max(0, l.amount)));
    const weights = extras.length ? ls.map((l) => Math.max(0, l.amount) * Math.max(0, l.ratePct)) : ls.map((l) => Math.max(0, l.tax));
    const useWeights = extras.length ? weights.some((w) => w > 0) : lineTax > 0;
    const tax = allocateByWeights(money(doc.tax - extraTotal), useWeights ? weights : ls.map((l) => Math.max(0, l.amount)));
    ls.forEach((l, i) => add(l.ratePct, taxable[i] ?? 0, tax[i] ?? 0, l.category, l.code, l.authority));
    // a tax per unit is shown against the taxed goods value (its saved base is a number of units)
    const taxedValue = (x: { lines?: number[] }) => money(ls.reduce((a, l, i) => a + ((x.lines?.length === ls.length ? x.lines[i] > 0 : l.ratePct > 0) ? taxable[i] ?? 0 : 0), 0));
    for (const x of extras) addExtra(x.name, x.fixed ? taxedValue(x) : x.base, x.amount);
    seen.add(id);
  }
  for (const d of docs) {
    if (seen.has(d.id)) continue;
    const extras = docExtras(d);
    const main = money(d.tax - extras.reduce((a, x) => a + x.amount, 0));
    const pct = d.taxable > 0 ? Math.round((main / d.taxable) * 10000) / 100 : 0;
    add(pct, d.taxable, main, pct > 0 ? "standard" : d.vatKind === "EXEMPT" ? "exempt" : "zero");
    for (const x of extras) addExtra(x.name, x.fixed ? d.taxable : x.base, x.amount);
  }
  const order = ["standard", "reduced", "zero", "exempt", "out_of_scope"];
  const rows = [...out.values()].sort((a, b) => b.ratePct - a.ratePct || order.indexOf(a.category || "") - order.indexOf(b.category || "") || String(a.code || "").localeCompare(String(b.code || "")));
  return [...rows, ...[...extraRows.values()].map((r) => ({ ...r, ratePct: r.taxable > 0 ? Math.round((r.tax / r.taxable) * 10000) / 100 : 0 }))];
}

export const NO_AUTHORITY = "No authority set";

/** Fix 652: output (sales by rate) and input (bills by rate) per authority; only shown when at least one code names one. */
export function byAuthority(output: GenRateRow[], input: GenRateRow[]): GenAuthorityRow[] {
  if (![...output, ...input].some((r) => r.authority)) return [];
  const out = new Map<string, GenAuthorityRow>();
  const at = (name: string) => out.get(name) || { authority: name, output: 0, input: 0, net: 0 };
  for (const r of output) { const row = at(r.authority || NO_AUTHORITY); row.output = money(row.output + r.tax); out.set(row.authority, row); }
  for (const r of input) { const row = at(r.authority || NO_AUTHORITY); row.input = money(row.input + r.tax); out.set(row.authority, row); }
  return [...out.values()].map((r) => ({ ...r, net: money(r.output - r.input) })).sort((a, b) => (a.authority === NO_AUTHORITY ? 1 : b.authority === NO_AUTHORITY ? -1 : a.authority.localeCompare(b.authority)));
}

/**
 * Fix 652: what each document should have moved on the tax accounts: an invoice its tax as output, a credit note the opposite, a
 * reverse-charge bill its tax as output and the recovered part as input, a recoverable bill the recovered part as input, a debit
 * note the opposite; tax not recovered was added to the cost and moves no tax account.
 */
export function expectedTax(doc: GenRegisterRow): { output: number; input: number } {
  const kept = money(doc.tax - (doc.notRecovered || 0));
  if (doc.kind === "invoice") return { output: doc.tax, input: 0 };
  if (doc.kind === "credit-note") return { output: -doc.tax, input: 0 };
  if (doc.kind === "purchase") return doc.vatKind === "REVERSE" ? { output: doc.tax, input: kept } : { output: 0, input: doc.recoverable ? kept : 0 };
  if (doc.vatKind === "REVERSE") return { output: -doc.tax, input: -kept };
  return { output: 0, input: doc.recoverable ? -kept : 0 };
}

/**
 * Fix 654: the amounts of notes and reverse-charge documents per authority: each document's figure shared over the lines of the
 * document it belongs to (a note: its invoice / bill; else its own lines) by their tax, else by amount; no lines = no authority.
 */
function authorityRows(docs: GenRegisterRow[], lines: GenLine[], value: (d: GenRegisterRow) => number): GenRateRow[] {
  const out: GenRateRow[] = [];
  for (const d of docs) {
    const amount = money(value(d));
    if (Math.abs(amount) < 0.0001) continue;
    const ls = lines.filter((l) => l.docId === (d.linkId || d.id));
    if (!ls.length) { out.push({ ratePct: 0, taxable: 0, tax: amount }); continue; }
    const byTax = ls.some((l) => l.tax > 0);
    const parts = allocateByWeights(amount, ls.map((l) => Math.max(0, byTax ? l.tax : l.amount)));
    ls.forEach((l, i) => out.push({ ratePct: l.ratePct, taxable: 0, tax: parts[i] ?? 0, ...(l.authority ? { authority: l.authority } : {}) }));
  }
  return out;
}

export function reconcileTax(input: { docs: GenRegisterRow[]; posted: GenPosted[]; ledgerOutput: number; ledgerInput: number; reportOutput: number; reportInput: number; halfUnit: number }): GenReconcile {
  const posted = new Map(input.posted.map((p) => [p.id, p]));
  const docs: GenDocDiff[] = [];
  for (const d of input.docs) {
    const want = expectedTax(d);
    const got = posted.get(d.id) || { id: d.id, output: 0, input: 0 };
    for (const side of ["output", "input"] as const) {
      const diff = money(got[side] - want[side]);
      if (Math.abs(diff) > input.halfUnit) docs.push({ kind: d.kind, id: d.id, no: d.no, date: d.date, expected: money(want[side]), posted: money(got[side]), diff, side });
    }
  }
  return {
    ledgerOutput: money(input.ledgerOutput),
    ledgerInput: money(input.ledgerInput),
    reportOutput: money(input.reportOutput),
    reportInput: money(input.reportInput),
    otherOutput: money(input.ledgerOutput - input.reportOutput),
    otherInput: money(input.ledgerInput - input.reportInput),
    docs: docs.slice(0, 300),
  };
}

export function buildGeneralTaxReport(input: {
  taxName: string;
  from: string;
  to: string;
  sales: GenRegisterRow[];
  purchases: GenRegisterRow[];
  saleLines: GenLine[];
  purchaseLines: GenLine[];
  parts: { name: string; output: number; input: number }[];
  reconcile?: GenReconcile | null;
}): GeneralTaxReport {
  const invoices = input.sales.filter((d) => d.kind === "invoice");
  const notes = input.sales.filter((d) => d.kind === "credit-note");
  const bills = input.purchases.filter((d) => d.kind === "purchase");
  // Fix 654: a return on a reverse-charge bill is a reverse-charge row with a minus sign (output and recovered input), not a debit note
  const rcDebits = input.purchases.filter((d) => d.kind === "debit-note" && d.vatKind === "REVERSE");
  const debits = input.purchases.filter((d) => d.kind === "debit-note" && d.vatKind !== "REVERSE");
  const sum = (rows: GenRegisterRow[], f: (r: GenRegisterRow) => number) => money(rows.reduce((a, r) => a + f(r), 0));
  const normalBills = bills.filter((b) => b.vatKind !== "REVERSE");
  const recoverableBills = normalBills.filter((b) => b.recoverable);
  const reverse = bills.filter((b) => b.vatKind === "REVERSE");
  // Fix 645: only the recovered part of a partly recovered bill is input tax; the rest is shown as not recoverable
  const kept = (r: GenRegisterRow) => money(r.tax - (r.notRecovered || 0));
  const outputTax = sum(invoices, (r) => r.tax);
  const creditNoteTax = sum(notes, (r) => r.tax);
  const inputTax = sum(recoverableBills, kept);
  const debitNoteTax = sum(debits.filter((d) => d.recoverable), kept);
  const reverseCharge = money(sum(reverse, (r) => r.tax) - sum(rcDebits, (r) => r.tax));
  const reverseInput = money(sum(reverse, kept) - sum(rcDebits, kept));
  const netOutput = money(outputTax - creditNoteTax + reverseCharge);
  const netInput = money(inputTax - debitNoteTax + reverseInput);
  const outputByRate = byRate(invoices, input.saleLines);
  const inputByRate = byRate(recoverableBills.map((b) => (b.notRecovered ? { ...b, tax: kept(b), originalTax: b.tax } : b)), input.purchaseLines);
  return {
    taxName: input.taxName,
    from: input.from,
    to: input.to,
    outputByRate,
    inputByRate,
    totals: {
      salesTaxable: sum(invoices, (r) => r.taxable),
      outputTax,
      creditNoteTax,
      netOutput,
      purchaseTaxable: sum(normalBills, (r) => r.taxable),
      inputTax,
      debitNoteTax,
      reverseCharge,
      reverseInput,
      netInput,
      notRecoverable: money(
        sum(normalBills.filter((b) => !b.recoverable), (r) => r.tax) - sum(debits.filter((d) => !d.recoverable), (r) => r.tax) +
          sum(bills.filter((b) => b.recoverable), (r) => r.notRecovered || 0) - sum(debits.filter((d) => d.recoverable), (r) => r.notRecovered || 0) -
          sum(rcDebits, (r) => r.notRecovered || 0),
      ),
      payable: money(netOutput - netInput),
    },
    parts: input.parts.map((p) => ({ ...p, output: money(p.output), input: money(p.input), net: money(p.output - p.input) })),
    byAuthority: byAuthority(
      [...outputByRate, ...authorityRows(notes, input.saleLines, (r) => -r.tax), ...authorityRows(reverse, input.purchaseLines, (r) => r.tax), ...authorityRows(rcDebits, input.purchaseLines, (r) => -r.tax)],
      [...inputByRate, ...authorityRows(debits.filter((d) => d.recoverable), input.purchaseLines, (r) => -kept(r)), ...authorityRows(reverse, input.purchaseLines, kept), ...authorityRows(rcDebits, input.purchaseLines, (r) => -kept(r))],
    ),
    reconcile: input.reconcile ?? null,
    sales: input.sales,
    purchases: input.purchases,
  };
}
