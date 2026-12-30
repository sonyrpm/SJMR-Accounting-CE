/**
 * Fix 954: the tax rows and the total a General company's sales, purchase and POS screens show while typing: the usual tax per rate and
 * each extra tax, by the same rules as the save (vat-allocate.ts, general-extras.ts). Other companies: the figures pass unchanged and
 * the screen keeps its one tax row (`rows` null).
 */
import { computeExtras, extrasFor, splitGeneralInclusive, type ExtraResult, type GenInclLine } from "./general-extras.ts";
import { splitInclusive, type InclSplitResult } from "./incl-vat-split.ts";
import { money, moneyHalfUnit } from "./money.ts";
import { activeRegime, generalTax } from "./tax/meta.ts";
import { allocateLineVat } from "./vat-allocate.ts";

export type FormTaxInput = {
  side: "sales" | "purchases";
  kind: string;
  /** `code` = the tax code of the line's rate (Fix 956: a levy may go on some rates only). */
  lines: Array<{ amount: number; quantity: number; ratePct: number; code?: string }>;
  discount: number;
  /** The usual tax as the screen worked it out, and the document with it. */
  vatAmount: number;
  totalAmount: number;
  /** Some line has a price with the tax inside: the document as inclusiveSplit took it apart. */
  split?: FormSplit | null;
  /** An opened document as it was saved: unchanged, it shows its own tax, not a levy added to the setup later. */
  saved?: { net: number; vat: number; /** Fix 956: nothing that decides the tax was changed since it was opened */ unchanged?: boolean } | null;
};

export type FormSplit = InclSplitResult & { extra?: ExtraResult };

/**
 * Fix 956: the sales lines whose price holds the tax, taken apart by the rules of the save: with the levies of a General company
 * (general-extras.ts), else as before (incl-vat-split.ts). null = no such line.
 */
export function inclusiveSplit(lines: GenInclLine[], opts: { discount: unknown; kind: string }): FormSplit | null {
  const setup = activeRegime() === "GEN" ? generalTax() : null;
  if (setup?.taxOn && opts.kind === "STANDARD" && extrasFor(setup.extras, "sales").length) return splitGeneralInclusive(setup.extras, lines, { discount: opts.discount, discountIncl: opts.discount });
  return splitInclusive(lines.map((l) => ({ quantity: l.quantity, unitPrice: l.unitPrice, rate: l.ratePct / 100, unitPriceIncl: l.unitPriceIncl })), { discount: opts.discount, discountIncl: opts.discount, kind: opts.kind, role: "sale" });
}

export function formTax(input: FormTaxInput): { vatAmount: number; totalAmount: number; rows: { label: string; amount: number }[] | null } {
  const same = { vatAmount: input.vatAmount, totalAmount: input.totalAmount, rows: null };
  if (activeRegime() !== "GEN" || !generalTax().taxOn || input.kind !== "STANDARD" || !input.lines.length) return same;
  const setup = generalTax();
  const role = input.side === "sales" ? "sale" : "purchase";
  const split = input.split ?? null;
  let perLine: number[];
  try {
    perLine = split ? split.lines.map((l) => l.vatAmount) : allocateLineVat({ lines: input.lines.map((l) => ({ amount: l.amount, rate: l.ratePct / 100 })), discount: input.discount, kind: input.kind, role }).lines.map((l) => l.vatAmount);
  } catch {
    return same;
  }
  const net = split ? split.subtotal : money(input.lines.reduce((a, l) => a + l.amount, 0));
  const untouched = input.saved && Math.abs(input.saved.net - net) < moneyHalfUnit() && input.saved.vat - input.vatAmount < moneyHalfUnit();
  const extra = untouched ? null : split ? split.extra ?? null : !extrasFor(setup.extras, input.side).length
    ? null
    : computeExtras(setup.extras, input.side, input.lines.map((l, i) => ({ amount: l.amount, quantity: l.quantity, tax: perLine[i], ratePct: l.ratePct, code: l.code })), input.discount);
  const rates = new Map<number, number>();
  input.lines.forEach((l, i) => { if (l.ratePct > 0) rates.set(l.ratePct, money((rates.get(l.ratePct) || 0) + perLine[i])); });
  const rows = [...rates].sort((a, b) => b[0] - a[0]).map(([pct, amount]) => ({ label: `${setup.taxName} ${Math.round(pct * 10000) / 10000}%`, amount }));
  for (const x of extra?.taxes ?? []) rows.push({ label: x.name, amount: x.amount });
  const vat = money(input.vatAmount + (extra?.total ?? 0));
  if (input.saved?.unchanged && Math.abs(input.saved.net - net) < moneyHalfUnit() && Math.abs(input.saved.vat - vat) > moneyHalfUnit()) {
    // the levies of the setup changed after it was saved
    return { vatAmount: money(input.saved.vat), totalAmount: money(input.totalAmount - input.vatAmount + input.saved.vat), rows: [{ label: `${setup.taxName} as saved`, amount: money(input.saved.vat) }] };
  }
  return { vatAmount: money(input.vatAmount + (extra?.total ?? 0)), totalAmount: money(input.totalAmount + (extra?.total ?? 0)), rows: rows.length > 1 ? rows : null };
}
