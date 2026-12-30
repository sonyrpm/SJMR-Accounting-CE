import { documentVat, lineVatOn, vatByLine, vatByRate } from "@/lib/tax-options";
import { money, moneyDecimals, moneyHalfUnit } from "@/lib/money";

export type VatAllocLine = { amount: number; rate: number };

export type VatAllocResult = {
  subtotal: number;
  vatAmount: number;
  totalAmount: number;
  lines: { vatAmount: number; discountShare: number; taxable: number }[];
};

function fils(n: number) {
  return Math.round(money(n) * 10 ** moneyDecimals());
}

function fromFils(n: number) {
  return money(n / 10 ** moneyDecimals());
}

/** Largest remainder. Equal remainders go to the earlier line. */
export function distributeFils(exact: number[], target: number): number[] {
  const count = exact.length;
  if (!count) return [];
  if (!Number.isFinite(target)) throw new Error("VAT allocation could not be reconciled");
  const floors = exact.map((value) => Math.floor(value + 1e-8));
  let remain = target - floors.reduce((sum, value) => sum + value, 0);
  const order = exact.map((_, index) => index);
  const frac = (index: number) => exact[index] - Math.floor(exact[index] + 1e-8);
  if (remain > 0) {
    order.sort((a, b) => {
      const diff = frac(b) - frac(a);
      return Math.abs(diff) > 1e-9 ? diff : a - b;
    });
  } else if (remain < 0) {
    order.sort((a, b) => {
      const diff = frac(a) - frac(b);
      return Math.abs(diff) > 1e-9 ? diff : a - b;
    });
  }
  let step = 0;
  const guard = count * (Math.abs(remain) + 2);
  while (remain !== 0 && step < guard) {
    const index = order[step % count];
    if (remain > 0) {
      floors[index] += 1;
      remain -= 1;
    } else if (floors[index] !== 0 || exact[index] < 0) {
      floors[index] -= 1;
      remain += 1;
    }
    step += 1;
  }
  if (remain !== 0) throw new Error("VAT allocation could not be reconciled");
  return floors;
}

function allocateShares(weights: number[], target: number): number[] {
  const total = weights.reduce((sum, value) => sum + value, 0);
  if (target === 0 || total === 0) return weights.map(() => 0);
  const exact = weights.map((value) => (target * value) / total);
  return distributeFils(exact, target);
}

/**
 * Mixed rates: each rate's lines share exactly the VAT of that rate's group (vatByRate), so line VAT per rate adds up to
 * the rate's VAT on the return. Only when the header is the grouped figure (new or edited documents); a saved header that
 * differs keeps the old split. null = not mixed or not applicable.
 */
function byRateGroups(lines: VatAllocLine[], discount: number, exact: number[], target: number): number[] | null {
  const groups = vatByRate(lines, discount);
  if (groups.length < 2) return null;
  if (groups.reduce((sum, group) => sum + fils(group.vat), 0) !== target) return null;
  const out = lines.map(() => 0);
  for (const group of groups) {
    const want = fils(group.vat);
    const weights = group.indices.map((i) => exact[i]);
    const sum = weights.reduce((a, b) => a + b, 0);
    if (want === 0) continue;
    if (Math.abs(sum) < 1e-8) return null;
    const split = distributeFils(weights.map((w) => (w * want) / sum), want);
    group.indices.forEach((i, at) => { out[i] = split[at]; });
  }
  return out;
}

/**
 * Header VAT stays on the existing document rule. Line VAT is only the fils
 * split of that header, so the lines add up to the document.
 * Fix 408: per-line packs (UAE) take each line's own VAT (vatByLine: discount shared first, then VAT rounded per line)
 * whenever the header is their sum (new or edited documents). A saved header that differs keeps the old split.
 */
export function allocateLineVat(opts: {
  lines: VatAllocLine[];
  discount: number;
  kind: string;
  role: "sale" | "purchase";
  headerVat?: number;
  lineVat?: boolean;
}): VatAllocResult {
  const perLine = opts.lineVat ?? lineVatOn();
  const header = documentVat(opts.lines, opts.discount, opts.kind, opts.role, { lineVat: perLine });
  const kind = String(opts.kind || "STANDARD").toUpperCase();
  const noVat = kind === "ZERO" || kind === "EXEMPT" || (kind === "REVERSE" && opts.role === "sale");
  if (perLine && !noVat) {
    const own = vatByLine(opts.lines, opts.discount);
    const sum = money(own.reduce((total, line) => total + line.vat, 0));
    if (opts.headerVat == null || fils(opts.headerVat) === fils(sum)) {
      return {
        subtotal: header.subtotal,
        vatAmount: opts.headerVat == null ? header.vatAmount : money(opts.headerVat),
        totalAmount: header.totalAmount,
        lines: own.map((line) => ({ vatAmount: line.vat, discountShare: line.discountShare, taxable: line.taxable })),
      };
    }
  }
  const amountFils = opts.lines.map((line) => fils(line.amount));
  const discountFils = allocateShares(amountFils, noVat ? fils(opts.discount) : fils(opts.discount));
  const target = opts.headerVat == null ? fils(header.vatAmount) : fils(opts.headerVat);
  const eligible = opts.lines.map((line) => !noVat && Math.abs(Number(line.rate) || 0) > 0.0000001);
  const exact = opts.lines.map((line, index) => {
    if (!eligible[index]) return 0;
    const taxable = amountFils[index] - discountFils[index];
    return taxable * Number(line.rate);
  });
  const exactSum = exact.reduce((sum, value) => sum + value, 0);
  let vatFils: number[];
  if (target === 0 || !eligible.some(Boolean)) {
    if (target !== 0) throw new Error("VAT allocation could not be reconciled");
    vatFils = opts.lines.map(() => 0);
  } else if (Math.abs(exactSum) < 1e-8) {
    throw new Error("VAT allocation could not be reconciled");
  } else {
    const scaled = exact.map((value) => (value * target) / exactSum);
    vatFils = byRateGroups(opts.lines, opts.discount, exact, target) || distributeFils(scaled, target);
    for (let index = 0; index < vatFils.length; index += 1) {
      if (!eligible[index] && vatFils[index] !== 0) throw new Error("VAT allocation could not be reconciled");
    }
  }
  return {
    subtotal: header.subtotal,
    vatAmount: opts.headerVat == null ? header.vatAmount : money(opts.headerVat),
    totalAmount: header.totalAmount,
    lines: opts.lines.map((_, index) => ({
      vatAmount: fromFils(vatFils[index] || 0),
      discountShare: fromFils(discountFils[index] || 0),
      taxable: fromFils((amountFils[index] || 0) - (discountFils[index] || 0)),
    })),
  };
}

/** Read-only print. Does not change a saved header. A large gap is left as stored. */
export function reconcileSavedLineVat(input: {
  lines: { amount: number; vatAmount: number; rate: number | null }[];
  discount: number;
  headerVat: number;
}): number[] {
  const stored = input.lines.map((line) => money(line.vatAmount || 0));
  const storedSum = money(stored.reduce((sum, value) => sum + value, 0));
  const target = money(input.headerVat || 0);
  if (Math.abs(storedSum - target) < moneyHalfUnit()) return stored;
  const gap = Math.abs(fils(target) - fils(storedSum));
  if (gap > Math.max(1, input.lines.length)) return stored;
  if (!input.lines.every((line) => line.rate != null && Number.isFinite(Number(line.rate)))) return stored;
  try {
    const alloc = allocateLineVat({
      lines: input.lines.map((line) => ({ amount: line.amount, rate: Number(line.rate) })),
      discount: input.discount,
      kind: Math.abs(target) < moneyHalfUnit() ? "ZERO" : "STANDARD",
      role: "sale",
      headerVat: target,
    });
    const next = alloc.lines.map((line) => line.vatAmount);
    if (Math.abs(money(next.reduce((sum, value) => sum + value, 0)) - target) < moneyHalfUnit()) return next;
  } catch {
    /* keep the stored line VAT */
  }
  return stored;
}

/**
 * Fix 408: a saved document is never re-totalled. When an edit leaves the lines (amounts and rates), the discount and the
 * VAT kind as they were, the stored VAT (header and lines) is kept even if today's rule would round it differently.
 * null = something changed (or the stored figures cannot be trusted), so the document is worked out again.
 */
export function keepStoredVat(
  stored: { discount: number; kind: string; vatAmount: number; ratePct: number | null; lines: { amount: number; ratePct: number | null; vatAmount: number }[] },
  next: { discount: number; kind: string; lines: { amount: number; ratePct: number }[] },
): { vatAmount: number; lineVats: number[] } | null {
  if (!stored.lines.length || stored.lines.length !== next.lines.length) return null;
  if (fils(stored.discount) !== fils(next.discount)) return null;
  if (String(stored.kind || "STANDARD").toUpperCase() !== String(next.kind || "STANDARD").toUpperCase()) return null;
  const rates: number[] = [];
  for (let i = 0; i < next.lines.length; i += 1) {
    const was = stored.lines[i];
    const pct = was.ratePct ?? stored.ratePct;
    if (pct == null || !Number.isFinite(Number(pct))) return null;
    if (fils(was.amount) !== fils(next.lines[i].amount)) return null;
    if (Math.abs(Number(pct) - Number(next.lines[i].ratePct || 0)) > 0.000001) return null;
    rates.push(Number(pct));
  }
  const vatAmount = money(stored.vatAmount || 0);
  const lineVats = reconcileSavedLineVat({
    lines: stored.lines.map((line, i) => ({ amount: line.amount, vatAmount: line.vatAmount, rate: rates[i] / 100 })),
    discount: stored.discount,
    headerVat: vatAmount,
  });
  if (fils(lineVats.reduce((sum, value) => sum + value, 0)) !== fils(vatAmount)) return null;
  return { vatAmount, lineVats };
}
