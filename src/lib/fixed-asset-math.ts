import { money, num } from "./money.ts";

export const OPENING_EQUITY = "9004";
export const DEPRECIATION_EXPENSE = "11013";
export const FA_OPEN_SOURCE = "Fixed asset";
export const FA_DEP_SOURCE = "Depreciation";
export const FA_RECLASS_SOURCE = "Depreciation reclass";

export function openingSourceId(accountId: string) {
  return `opening:${accountId}`;
}

export function depreciationSourceId(accountId: string, requestId: string) {
  return `dep:${accountId}:${requestId}`;
}

export function reclassSourceId(voucherId: string) {
  return `reclass:${voucherId}`;
}

export function openingValue(qty: unknown, rate: unknown) {
  return money(num(qty) * num(rate));
}

export function assertOpeningPair(qty: unknown, rate: unknown) {
  const q = num(qty);
  const r = num(rate);
  if (q < 0 || r < 0) throw new Error("Opening quantity and price cannot be negative.");
  if ((q > 0 && r <= 0) || (r > 0 && q <= 0)) {
    throw new Error("Enter both opening quantity and price, or leave both empty.");
  }
  return { qty: q, rate: money(r), amount: openingValue(q, r) };
}

/** Net book value is the cost ledger plus the linked contra ledger. Both are debit minus credit. */
export function netBookValue(costSigned: unknown, contraSigned: unknown) {
  return money(num(costSigned) + num(contraSigned));
}

/** Usual accumulated depreciation is a contra credit, shown as a positive deduction. A debit stays negative. */
export function accumulatedDepreciation(contraSigned: unknown) {
  return money(-num(contraSigned));
}

export function assertResidual(value: unknown) {
  const residual = money(value);
  if (!Number.isFinite(num(value)) || residual < 0) throw new Error("Residual value cannot be negative.");
  return residual;
}

export function assertDepreciation(bookValue: unknown, amount: unknown, residual: unknown = 0) {
  const value = money(bookValue);
  const floor = assertResidual(residual);
  if (floor - value > 0.009) throw new Error("Residual value is already above the net book value.");
  const available = money(value - floor);
  const dep = money(amount);
  if (!Number.isFinite(num(amount)) || dep <= 0) throw new Error("Enter the amount to depreciate.");
  if (available <= 0.005) throw new Error("This asset has no value left to depreciate.");
  if (dep - available > 0.009) throw new Error("Depreciation cannot be more than the current value.");
  return { amount: dep, newValue: money(value - dep), available, residual: floor };
}

export function isIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function openingJournalLines(code: string, name: string, qty: number, rate: number) {
  const pair = assertOpeningPair(qty, rate);
  return [
    { code, debit: pair.amount, credit: 0, narration: `Opening quantity ${pair.qty} × ${pair.rate.toFixed(2)}` },
    { code: OPENING_EQUITY, debit: 0, credit: pair.amount, narration: `Opening balance — ${name}` },
  ];
}

export function depreciationJournalLines(input: {
  expenseCode?: string;
  contraCode: string;
  name: string;
  netBookValue: number;
  amount: number;
  residual?: number;
}) {
  const contra = String(input.contraCode || "").trim();
  const expense = String(input.expenseCode || DEPRECIATION_EXPENSE).trim();
  if (!contra) throw new Error("This asset has no accumulated depreciation account. Depreciation was not posted.");
  if (contra === expense) throw new Error("Depreciation expense and accumulated depreciation must be different accounts.");
  const dep = assertDepreciation(input.netBookValue, input.amount, input.residual ?? 0);
  return [
    { code: expense, debit: dep.amount, credit: 0, narration: `Depreciation — ${input.name}` },
    { code: contra, debit: 0, credit: dep.amount, narration: `Depreciation — ${input.name}` },
  ];
}

/** Move a confirmed old direct credit off the cost ledger. The original expense voucher is not repeated. */
export function reclassJournalLines(assetCode: string, contraCode: string, name: string, amount: number) {
  const dep = money(amount);
  const asset = String(assetCode || "").trim();
  const contra = String(contraCode || "").trim();
  if (!asset || !contra || asset === contra) throw new Error("Reclassification needs the cost account and its accumulated depreciation account.");
  if (dep <= 0) throw new Error("Nothing to reclassify.");
  return [
    { code: asset, debit: dep, credit: 0, narration: `Reclassify depreciation — ${name}` },
    { code: contra, debit: 0, credit: dep, narration: `Reclassify depreciation — ${name}` },
  ];
}
