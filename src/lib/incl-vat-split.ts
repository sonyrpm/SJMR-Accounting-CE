/**
 * Fix 487: VAT-inclusive rates that keep the agreed price.
 *
 * With the incl. VAT tick, the Rate is the price per unit INCLUDING VAT and that is what is stored (unit_price_incl). The gross
 * of a line is round(qty x rate incl. VAT); the net and VAT are worked out from the gross, so 1 x 250.00 at 5% is 238.10 net +
 * 11.90 VAT = 250.00 (before, the rate was turned into 238.10 first and VAT 5% of that = 11.91, payable 250.01).
 *
 * Rule (UAE default, line VAT rounding Off, Fix 481 / MoF e-invoicing guidelines v2.1 §12.2 item 5 - VAT once per rate):
 *   - inclusive lines of one rate: group net = round(group gross / (1 + rate)); group VAT = group gross - group net. The group net
 *     is shared over its lines by gross (largest remainder in the smallest currency unit, ties to the earlier line) and each
 *     line's VAT = its gross - its net, so every line's net + VAT = its agreed gross and the lines add up to the document.
 *   - exclusive lines of the same rate (a mixed group): VAT = round(their taxable x rate), as before; the group VAT is the sum
 *     of the two parts (each part is within half a fils of rate x net, so the group meets aligned-ibrp-s-09's 0.02 slack).
 *   - line VAT rounding On applies to groups of exclusive lines only. Groups containing inclusive lines always reconcile by rate.
 * Discount:
 *   - every priced line inclusive: the discount is typed INCLUDING VAT (discount_incl). It is shared over the lines by gross and
 *     the payable is exactly the agreed gross minus that discount; the stored discount is the net part of it.
 *   - otherwise the discount is excluding VAT, as before (shared over the lines by net amount, the books' split); the VAT inside
 *     an inclusive line's share is round(share x rate).
 * Zero-rated, exempt and reverse-charge (sale) documents carry no VAT, so an inclusive line's net is its gross.
 * Pure: no database, no screen. Returns null when no line is inclusive, so every other document is worked out exactly as before.
 */
import { money, moneyDecimals, num } from "./money.ts";
import { lineVatOn } from "./tax-options.ts";

export type InclSplitLine = { quantity: unknown; unitPrice: unknown; rate: number; unitPriceIncl?: unknown };

export type InclSplitResult = {
  lines: Array<{ amount: number; unitPrice: number; vatAmount: number; discountShare: number; taxable: number; gross: number | null }>;
  subtotal: number;
  /** The discount excluding VAT (what the books, VAT return and e-invoice carry). */
  discount: number;
  /** The discount as typed including VAT, or null when the discount is excluding VAT. */
  discountIncl: number | null;
  vatAmount: number;
  totalAmount: number;
};

/** A stored / typed VAT-inclusive rate: a finite number that is not negative. Empty, null and text are "not inclusive". */
export function inclRateOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function isInclLine(line: { unitPriceIncl?: unknown }): boolean {
  return inclRateOf(line.unitPriceIncl) !== null;
}

/** Shares `target` units over non-negative weights, largest remainder; equal remainders go to the earlier line. */
export function shareUnits(weights: number[], target: number): number[] {
  const out = weights.map(() => 0);
  if (!target || !weights.length) return out;
  const w = weights.map((value) => Math.max(0, value));
  const total = w.reduce((sum, value) => sum + value, 0);
  if (!total) {
    out[out.length - 1] = target;
    return out;
  }
  const sign = target < 0 ? -1 : 1;
  const want = Math.abs(target);
  const exact = w.map((value) => (want * value) / total);
  const floors = exact.map((value) => Math.floor(value + 1e-8));
  let left = want - floors.reduce((sum, value) => sum + value, 0);
  const order = exact.map((_, i) => i).sort((a, b) => {
    const diff = (exact[b] - floors[b]) - (exact[a] - floors[a]);
    return Math.abs(diff) > 1e-9 ? diff : a - b;
  });
  for (let step = 0; left > 0 && order.length; step += 1, left -= 1) floors[order[step % order.length]] += 1;
  return floors.map((value) => value * sign);
}

/**
 * The unit price (excluding VAT) stored with an inclusive line: the fewest decimals (2 to 8) for which round(qty x price) is
 * exactly the line's net, so the printed rate x qty and the e-invoice's quantity x price rule (Fix 470b) agree with the amount.
 */
export function netUnitPrice(net: number, quantity: number): number {
  const q = num(quantity);
  if (!(q > 0)) return money(net);
  for (const d of [2, 3, 4, 5, 6, 8]) {
    const f = 10 ** d;
    const unit = Math.round((net / q) * f) / f;
    if (money(q * unit) === money(net)) return unit;
  }
  return Math.round((net / q) * 1e8) / 1e8;
}

export function splitInclusive(
  lines: InclSplitLine[],
  opts: { discount?: unknown; discountIncl?: unknown; kind?: string; role?: "sale" | "purchase"; lineVat?: boolean },
): InclSplitResult | null {
  if (!lines.some(isInclLine)) return null;
  const scale = 10 ** moneyDecimals();
  const toU = (value: number) => Math.round(money(value) * scale);
  const fromU = (units: number) => money(units / scale);
  const kind = String(opts.kind || "STANDARD").toUpperCase();
  const noVat = kind === "ZERO" || kind === "EXEMPT" || (kind === "REVERSE" && (opts.role || "sale") === "sale");
  const perLine = opts.lineVat ?? lineVatOn();
  const incl = lines.map(isInclLine);
  const rates = lines.map((line) => (noVat ? 0 : Math.max(0, num(line.rate))));
  const netOf = (grossUnits: number, rate: number) => toU(fromU(grossUnits) / (1 + rate));
  const gross = lines.map((line, i) => (incl[i] ? toU(num(line.quantity) * (inclRateOf(line.unitPriceIncl) ?? 0)) : 0));
  const net = lines.map((line, i) => (incl[i] ? 0 : toU(num(line.quantity) * num(line.unitPrice))));

  // rate groups (same rate within 1e-9), in line order
  const groups: Array<{ rate: number; idx: number[] }> = [];
  rates.forEach((rate, i) => {
    const hit = groups.find((g) => Math.abs(g.rate - rate) < 1e-9);
    if (hit) hit.idx.push(i);
    else groups.push({ rate, idx: [i] });
  });

  // 1) the net of each inclusive line before any discount
  for (const g of groups) {
    const ii = g.idx.filter((i) => incl[i]);
    if (!ii.length) continue;
    const groupNet = netOf(ii.reduce((s, i) => s + gross[i], 0), g.rate);
    const split = shareUnits(ii.map((i) => gross[i]), groupNet);
    ii.forEach((i, at) => { net[i] = split[at]; });
  }

  const vat = lines.map(() => 0);
  const disc = lines.map(() => 0);
  const priced = lines.map((_, i) => (incl[i] ? gross[i] : net[i]) !== 0);
  const allIncl = lines.every((_, i) => incl[i] || !priced[i]);
  const typedIncl = opts.discountIncl === null || opts.discountIncl === undefined || opts.discountIncl === "" ? null : num(opts.discountIncl);
  const grossDiscount = allIncl && typedIncl !== null;

  if (grossDiscount) {
    // 2a) discount typed including VAT: shared by gross; the payable is the agreed gross minus it
    const shares = shareUnits(gross, toU(typedIncl as number));
    for (const g of groups) {
      const ii = g.idx.filter((i) => incl[i]);
      if (!ii.length) continue;
      const after = ii.map((i) => gross[i] - shares[i]);
      const taxable = shareUnits(after, netOf(after.reduce((s, v) => s + v, 0), g.rate));
      ii.forEach((i, at) => {
        vat[i] = after[at] - taxable[at];
        disc[i] = net[i] - taxable[at];
      });
    }
  } else {
    // 2b) discount excluding VAT (as before): shared over every line by net amount
    const shares = shareUnits(net, toU(num(opts.discount)));
    shares.forEach((value, i) => { disc[i] = value; });
    for (const g of groups) {
      const ii = g.idx.filter((i) => incl[i]);
      const ee = g.idx.filter((i) => !incl[i]);
      if (ii.length) {
        const inside = toU(fromU(ii.reduce((s, i) => s + disc[i], 0)) * g.rate);
        const cut = shareUnits(ii.map((i) => disc[i]), inside);
        ii.forEach((i, at) => { vat[i] = gross[i] - net[i] - cut[at]; });
      }
      if (ee.length && g.rate > 0) {
        if (perLine && !ii.length) {
          ee.forEach((i) => { vat[i] = toU(fromU(net[i] - disc[i]) * g.rate); });
        } else {
          const taxable = ee.map((i) => net[i] - disc[i]);
          const want = toU(fromU(taxable.reduce((s, v) => s + v, 0)) * g.rate);
          const split = shareUnits(taxable, want);
          ee.forEach((i, at) => { vat[i] = split[at]; });
        }
      }
    }
  }

  const subtotalU = net.reduce((s, v) => s + v, 0);
  const discountU = disc.reduce((s, v) => s + v, 0);
  const vatU = vat.reduce((s, v) => s + v, 0);
  return {
    lines: lines.map((line, i) => ({
      amount: fromU(net[i]),
      unitPrice: incl[i] ? netUnitPrice(fromU(net[i]), num(line.quantity)) : num(line.unitPrice),
      vatAmount: fromU(vat[i]),
      discountShare: fromU(disc[i]),
      taxable: fromU(net[i] - disc[i]),
      gross: incl[i] ? fromU(gross[i]) : null,
    })),
    subtotal: fromU(subtotalU),
    discount: fromU(discountU),
    discountIncl: grossDiscount ? fromU(toU(typedIncl as number)) : null,
    vatAmount: fromU(vatU),
    totalAmount: fromU(subtotalU - discountU + vatU),
  };
}

/** The net of each line after its share of the document discount (shared by net amount, the books' split). */
export function inclusiveLineNets(amounts: number[], discount: unknown): number[] {
  const scale = 10 ** moneyDecimals();
  const units = amounts.map((value) => Math.round(money(value) * scale));
  const shares = shareUnits(units, Math.round(money(discount) * scale));
  return units.map((value, i) => money((value - shares[i]) / scale));
}

export type CreditedReturn = { quantity: number; net: number; vat: number };

/** Round the cumulative return, then deduct the amounts already credited. The last return clears the original line. */
export function inclusiveReturn(
  net: number, vat: number, take: number, sold: number,
  credited: CreditedReturn = { quantity: 0, net: 0, vat: 0 },
): { net: number; vat: number } {
  if (!(sold > 0) || !(take > 0)) return { net: 0, vat: 0 };
  const quantity = Math.min(sold, credited.quantity + take);
  const gross = money(money(((net + vat) * quantity) / sold) - credited.net - credited.vat);
  const partNet = money(money((net * quantity) / sold) - credited.net);
  return { net: partNet, vat: money(gross - partNet) };
}
