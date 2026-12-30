/**
 * Fix 649: preview of a General company's tax setup before it is activated: one sale or one purchase with the given lines (Fix 954:
 * the example beside the tax setup screen has two lines with their own rates) and a discount. Shows each base, each tax (usual tax,
 * its parts, extra taxes), the document total and the journal lines, worked out with the same rules as a saved document
 * (general-extras.ts, allocateByWeights, partial recovery, reverse charge).
 * Pure: nothing is saved. The figures of a real document come from the document save itself.
 */
import { money } from "./money.ts";
import { allocateByWeights } from "./tax/gst-split.ts";
import { computeExtras, extrasFor, splitGeneralInclusive } from "./general-extras.ts";
import { GEN_PART_ACCOUNTS, partAccountsOf, type GeneralTax } from "./tax/packs/gen/profile.ts";

export type PreviewLine = { price: number; quantity: number; /** none = the usual rate */ ratePct?: number; /** Fix 956: its short code, for extra taxes that go on some rates */ code?: string };
export type PreviewSample = { price: number; quantity: number; discount: number; inclusive?: boolean; reverse?: boolean; /** Fix 954: several lines (price and quantity above are not used then) */ lines?: PreviewLine[] };
export type PreviewTax = { name: string; base: number; ratePct?: number; perUnit?: number; amount: number; account: string };
export type PreviewJournal = { account: string; what: string; debit: number; credit: number };
export type PreviewSide = {
  side: "sales" | "purchases";
  net: number;
  /** the amount before tax of each line */
  lineNets: number[];
  taxes: PreviewTax[];
  tax: number;
  total: number;
  /** purchases: tax added to the cost because it is not recovered */
  notRecovered: number;
  journal: PreviewJournal[];
  note: string;
};

const ACC = { ar: "AR", ap: "AP", sales: "Sales", cost: "Purchases / expense" } as const;

/** The usual tax and its parts, one group per rate (parts by their shares, in whole minor units). */
function mainTaxes(setup: GeneralTax, groups: RateGroup[], side: "output" | "input"): PreviewTax[] {
  const accounts = setup.parts.length < 2 ? [GEN_PART_ACCOUNTS[0]] : partAccountsOf(setup);
  return groups.flatMap((g): PreviewTax[] => {
    if (setup.parts.length < 2) return [{ name: setup.taxName, base: g.base, ratePct: g.ratePct, amount: g.amount, account: accounts[0][side] }];
    const shares = allocateByWeights(g.amount, setup.parts.map((p) => p.sharePct));
    return setup.parts.map((p, i) => ({ name: `${setup.taxName} - ${p.name}`, base: g.base, ratePct: money((g.ratePct * p.sharePct) / 100), amount: shares[i], account: accounts[i][side] }));
  });
}
type RateGroup = { ratePct: number; base: number; amount: number };

export function previewGeneralTax(setup: GeneralTax, sample: PreviewSample, side: "sales" | "purchases"): PreviewSide {
  const lines = (sample.lines ?? [{ price: sample.price, quantity: sample.quantity }]).map((l) => ({
    qty: Number(l.quantity) || 0,
    price: Number(l.price) || 0,
    code: "code" in l ? l.code : undefined,
    rate: setup.taxOn ? l.ratePct ?? setup.defaultRatePct : 0,
    gross: money((Number(l.price) || 0) * (Number(l.quantity) || 0)),
  }));
  const discount = money(Number(sample.discount) || 0);
  if (discount > money(lines.reduce((a, l) => a + l.gross, 0))) throw new Error("The discount is more than the line.");
  const inclusive = sample.inclusive === true && setup.taxOn;
  // Fix 956: a price that holds the extra taxes too is taken apart by the rules of a saved document
  const split = inclusive && side === "sales" && extrasFor(setup.extras, side).length
    ? splitGeneralInclusive(setup.extras, lines.map((l) => ({ quantity: l.qty, unitPrice: l.price, unitPriceIncl: l.price, ratePct: l.rate, code: l.code })), { discountIncl: discount })
    : null;
  const off = discount > 0 ? allocateByWeights(discount, lines.map((l) => l.gross)) : lines.map(() => 0);
  const nets = split ? split.lines.map((l) => l.taxable) : lines.map((l, i) => (inclusive ? money(money(l.gross - off[i]) / (1 + l.rate / 100)) : money(l.gross - off[i])));
  const own = split ? split.lines.map((l) => l.vatAmount) : lines.map((l, i) => (inclusive ? money(money(l.gross - off[i]) - nets[i]) : money((nets[i] * l.rate) / 100)));
  const net = money(nets.reduce((a, b) => a + b, 0));
  const groups: RateGroup[] = [];
  lines.forEach((l, i) => {
    const g = groups.find((x) => x.ratePct === l.rate);
    if (g) { g.base = money(g.base + nets[i]); g.amount = money(g.amount + own[i]); } else groups.push({ ratePct: l.rate, base: nets[i], amount: own[i] });
  });
  const reverse = side === "purchases" && sample.reverse === true;
  if (reverse && !setup.reverseCharge) throw new Error("Reverse charge is not switched on in this setup.");
  const io = side === "sales" ? "output" : "input";
  const taxes = setup.taxOn ? mainTaxes(setup, groups, io) : [];
  if (setup.taxOn && !reverse) {
    const extra = split ? split.extra : computeExtras(setup.extras, side, lines.map((l, i) => ({ amount: l.gross, quantity: l.qty, tax: own[i], ratePct: l.rate, code: l.code })), discount);
    for (const x of extra.taxes) {
      const def = setup.extras[x.index];
      taxes.push({ name: x.name, base: x.base, ...(def.kind === "fixed" ? { perUnit: def.value } : { ratePct: def.value }), amount: x.amount, account: io === "output" ? x.output : x.input });
    }
  }
  const tax = money(taxes.reduce((a, t) => a + t.amount, 0));
  const journal: PreviewJournal[] = [];
  let notRecovered = 0;
  let note = "";
  if (side === "sales") {
    journal.push({ account: ACC.ar, what: "Customer", debit: money(net + tax), credit: 0 }, { account: ACC.sales, what: "Sales", debit: 0, credit: net });
    for (const t of taxes) if (t.amount > 0) journal.push({ account: t.account, what: `Output ${t.name}`, debit: 0, credit: t.amount });
    return { side, net, lineNets: nets, taxes, tax, total: money(net + tax), notRecovered, journal, note };
  }
  // purchases: how much of the tax is recovered
  const pct = setup.inputRecovery === "no" ? 0 : setup.inputRecovery === "partial" ? setup.recoverPct : 100;
  const recovered = taxes.map((t) => money((t.amount * pct) / 100));
  notRecovered = money(tax - recovered.reduce((a, b) => a + b, 0));
  if (setup.inputRecovery === "bill") note = "Recovery is chosen on each bill; shown here as recoverable.";
  if (reverse) {
    // the supplier is owed the price; the company charges itself the tax: output in full, input as far as it is recovered
    journal.push({ account: ACC.cost, what: "Cost", debit: money(net + notRecovered), credit: 0 });
    taxes.forEach((t, i) => { if (recovered[i] > 0) journal.push({ account: t.account, what: `Input ${t.name} (reverse charge)`, debit: recovered[i], credit: 0 }); });
    journal.push({ account: ACC.ap, what: "Supplier", debit: 0, credit: net });
    const outputs = setup.taxOn ? mainTaxes(setup, groups, "output") : [];
    for (const t of outputs) if (t.amount > 0) journal.push({ account: t.account, what: `Output ${t.name} (reverse charge)`, debit: 0, credit: t.amount });
    return { side, net, lineNets: nets, taxes, tax, total: net, notRecovered, journal, note };
  }
  journal.push({ account: ACC.cost, what: "Cost", debit: money(net + notRecovered), credit: 0 });
  taxes.forEach((t, i) => { if (recovered[i] > 0) journal.push({ account: t.account, what: `Input ${t.name}`, debit: recovered[i], credit: 0 }); });
  journal.push({ account: ACC.ap, what: "Supplier", debit: 0, credit: money(net + tax) });
  return { side, net, lineNets: nets, taxes, tax, total: money(net + tax), notRecovered, journal, note };
}
