/**
 * Fix 647: extra taxes of a General company, on top of the line's own tax (its tax code). Each extra tax is
 *  - a percentage of the line's net amount (after its share of the document discount), or
 *  - a fixed amount per unit (quantity x amount),
 * and a percentage may be compound: its base then also holds the line's own tax and the extra taxes before it (in their order).
 * Extra taxes apply only to lines whose own tax rate is above 0 and only on the side they are set for (sales, purchases, both).
 * Fix 956: an extra tax may be limited to chosen rates (by their tax code); a price with the taxes inside is taken apart by
 * splitGeneralInclusive; each line's share of an extra tax is kept with the document, so a returned line gives back exactly its own.
 * Each line's amount is rounded to the company's minor unit; the document's amount of an extra tax is the sum of its lines.
 * Pure: used by the document save (line-taxes.ts) and by the setup preview (general-tax-preview.ts).
 */
import { money, moneyDecimals } from "./money.ts";
import { inclRateOf, inclusiveLineNets, isInclLine, netUnitPrice, shareUnits, type InclSplitResult } from "./incl-vat-split.ts";
import { allocateByWeights } from "./tax/gst-split.ts";
import type { GeneralExtraTax } from "./tax/packs/gen/profile.ts";

/** `code` = the tax code of the line's rate (Fix 956: extra taxes that go on some rates only). */
export type ExtraLineIn = { amount: number; quantity: number; tax: number; ratePct: number; code?: string };
export type ExtraResult = {
  /** One row per extra tax that applies on this side: its base (sum of line bases) and amount. */
  taxes: Array<{ index: number; name: string; output: string; input: string; base: number; amount: number; kind?: "fixed" | "percent"; /** Fix 956: its amount on each line, in line order */ lines?: number[] }>;
  /** Extra tax of each line (sum over the extra taxes). */
  perLine: number[];
  total: number;
};

export function extrasFor(extras: GeneralExtraTax[], side: "sales" | "purchases"): Array<GeneralExtraTax & { index: number }> {
  return extras.map((x, index) => ({ ...x, index })).filter((x) => x.scope === "both" || x.scope === side);
}

/** Fix 956: the extra tax goes on this line: the line is taxed and, when the extra tax names its rates, the line has one of them. */
export function extraOnLine(x: Pick<GeneralExtraTax, "rates">, line: { ratePct: number; code?: string }): boolean {
  if (!(Number(line.ratePct) > 0)) return false;
  if (!x.rates?.length) return true;
  const code = String(line.code ?? "").trim().toLowerCase();
  return code !== "" && x.rates.some((r) => r.toLowerCase() === code);
}

export function computeExtras(extras: GeneralExtraTax[], side: "sales" | "purchases", lines: ExtraLineIn[], discount: number): ExtraResult {
  const gross = lines.map((l) => Math.max(0, money(l.amount)));
  const shares = money(discount) > 0 ? allocateByWeights(money(discount), gross) : gross.map(() => 0);
  return extrasOnNets(extras, side, lines, gross.map((g, i) => money(g - (shares[i] || 0))));
}

/** The extra taxes of lines whose net amounts (after the document discount) are known. */
function extrasOnNets(extras: GeneralExtraTax[], side: "sales" | "purchases", lines: Array<Omit<ExtraLineIn, "amount">>, nets: number[]): ExtraResult {
  const apply = extrasFor(extras, side);
  const perLine = lines.map(() => 0);
  if (!apply.length || !lines.length) return { taxes: [], perLine, total: 0 };
  const taxes: ExtraResult["taxes"] = [];
  for (const x of apply) {
    let base = 0;
    let amount = 0;
    const each = lines.map(() => 0);
    lines.forEach((l, i) => {
      if (!extraOnLine(x, l)) return;
      let lineBase: number;
      let lineAmount: number;
      if (x.kind === "fixed") {
        lineBase = Number(l.quantity) || 0;
        lineAmount = money(lineBase * x.value);
      } else {
        lineBase = x.compound ? money(nets[i] + money(l.tax) + perLine[i]) : nets[i];
        lineAmount = money((lineBase * x.value) / 100);
      }
      base = x.kind === "fixed" ? base + lineBase : money(base + lineBase);
      amount = money(amount + lineAmount);
      perLine[i] = money(perLine[i] + lineAmount);
      each[i] = lineAmount;
    });
    taxes.push({ index: x.index, name: x.name, output: x.output, input: x.input, base, amount, kind: x.kind === "fixed" ? "fixed" : "percent", lines: each });
  }
  return { taxes, perLine, total: money(taxes.reduce((a, t) => a + t.amount, 0)) };
}

export type GenInclLine = { quantity: unknown; unitPrice: unknown; unitPriceIncl?: unknown; ratePct: number; code?: string };
/** As InclSplitResult (its tax and total are the line's own tax only), with the extra taxes that come on top of those figures. */
export type GenInclSplit = InclSplitResult & { extra: ExtraResult };

/**
 * Fix 956: sales lines whose price holds the usual tax AND the extra taxes (null = no such line). The price agreed with the customer
 * stays exact: net + own tax + extra taxes of an inclusive line = quantity x its price. The net is found from the price (each percent
 * grows with the net, an amount per unit does not), the extra taxes are worked out on it by the usual rules, the line's own tax is what
 * is left. The discount follows incl-vat-split.ts: typed with the tax inside when every priced line is inclusive, else before tax.
 */
export function splitGeneralInclusive(extras: GeneralExtraTax[], lines: GenInclLine[], opts: { discount?: unknown; discountIncl?: unknown }): GenInclSplit | null {
  if (!lines.some(isInclLine)) return null;
  const apply = extrasFor(extras, "sales");
  const scale = 10 ** moneyDecimals();
  const units = (v: number) => Math.round(money(v) * scale);
  const incl = lines.map(isInclLine);
  const qty = lines.map((l) => Number(l.quantity) || 0);
  const rate = lines.map((l) => Math.max(0, Number(l.ratePct) || 0) / 100);
  const gross = lines.map((l, i) => (incl[i] ? money(qty[i] * (inclRateOf(l.unitPriceIncl) ?? 0)) : 0));
  /** the net of a price that holds every tax of the line: price = net x grow + fixed */
  const netOf = (price: number, i: number) => {
    let grow = rate[i];
    let fixed = 0;
    for (const x of apply) {
      if (!extraOnLine(x, lines[i])) continue;
      if (x.kind === "fixed") fixed += money(qty[i] * x.value);
      else if (x.compound) {
        const base = 1 + grow;
        grow += (base * x.value) / 100;
        fixed += (fixed * x.value) / 100;
      } else grow += x.value / 100;
    }
    if (price < fixed) throw new Error("A price with the tax inside is lower than the tax per unit in it. Type a higher price.");
    return money((price - fixed) / (1 + grow));
  };
  const net = lines.map((l, i) => (incl[i] ? netOf(gross[i], i) : money(qty[i] * (Number(l.unitPrice) || 0))));
  const typed = opts.discountIncl === null || opts.discountIncl === undefined || opts.discountIncl === "" ? null : money(Number(opts.discountIncl) || 0);
  const inside = typed !== null && lines.every((_, i) => incl[i] || net[i] === 0);
  /** what the customer pays for the line (inclusive lines whose price is known to the last unit) */
  const pays: Array<number | null> = lines.map((_, i) => (incl[i] ? gross[i] : null));
  let after: number[];
  if (inside && typed) {
    shareUnits(gross.map(units), units(typed)).forEach((cut, i) => { if (incl[i]) pays[i] = money(gross[i] - cut / scale); });
    after = lines.map((_, i) => (incl[i] ? netOf(pays[i]!, i) : net[i]));
  } else {
    after = inclusiveLineNets(net, inside ? 0 : opts.discount);
    after.forEach((v, i) => { if (v !== net[i]) pays[i] = null; });
  }
  const own = after.map((v, i) => money(v * rate[i]));
  const extra = extrasOnNets(extras, "sales", lines.map((l, i) => ({ quantity: qty[i], tax: own[i], ratePct: l.ratePct, code: l.code })), after);
  pays.forEach((price, i) => { if (price !== null && rate[i] > 0) own[i] = money(price - after[i] - extra.perLine[i]); });
  const sum = (list: number[]) => money(list.reduce((a, b) => a + b, 0));
  const subtotal = sum(net);
  const vatAmount = sum(own);
  return {
    lines: lines.map((l, i) => ({
      amount: net[i], unitPrice: incl[i] ? netUnitPrice(net[i], qty[i]) : Number(l.unitPrice) || 0, vatAmount: own[i],
      discountShare: money(net[i] - after[i]), taxable: after[i], gross: incl[i] ? gross[i] : null,
    })),
    subtotal, discount: money(subtotal - sum(after)), discountIncl: inside ? typed : null, vatAmount, totalAmount: money(sum(after) + vatAmount), extra,
  };
}

/** Saved on the document (gen_extra_tax): what each extra tax came to, and its accounts. */
/** Fix 654: `kind` fixed = `base` is a number of units (saved since Fix 654; older rows have none and are read as percent). */
/** Fix 956: `lines` = its amount on each line, in line order (older rows have none). */
export type SavedExtra = { name: string; output: string; input: string; base: number; amount: number; kind?: "fixed"; lines?: number[] };

export function savedExtrasOf(raw: unknown): SavedExtra[] {
  try {
    const list = typeof raw === "string" ? JSON.parse(raw || "[]") : raw;
    if (!Array.isArray(list)) return [];
    return list
      .map((x) => (x && typeof x === "object" ? (x as Record<string, unknown>) : {}))
      .map((x) => ({ name: String(x.name || ""), output: String(x.output || ""), input: String(x.input || ""), base: Number(x.base) || 0, amount: money(Number(x.amount) || 0), ...(x.kind === "fixed" ? { kind: "fixed" as const } : {}), ...(Array.isArray(x.lines) ? { lines: x.lines.map((v) => money(Number(v) || 0)) } : {}) }))
      .filter((x) => x.output && x.input && x.amount > 0);
  } catch {
    return [];
  }
}
