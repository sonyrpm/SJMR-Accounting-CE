import { nid } from "./ids.ts";
import { lineAmount, money } from "./money.ts";
import { inclRateOf } from "./incl-vat-split.ts";

export type CopyLine = {
  itemId?: string | null;
  description?: string;
  extraDesc?: string;
  quantity?: number;
  unitPrice?: number;
  /** Fix 487: the source line's rate incl. VAT (null = an ordinary line). */
  unitPriceIncl?: number | null;
  taxRateId?: string;
  jobId?: string;
  incomeAccount?: string;
  incomeSource?: string;
};

export type CopiedLine = {
  id: string;
  itemId?: string | null;
  description: string;
  extraDesc?: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  vatAmount: number;
  taxRateId?: string;
  taxManual?: boolean;
  jobId?: string;
  incomeAccount?: string;
  incomeSource?: string;
  incomeSnapshot?: boolean;
  /** Fix 487: copied with the incl. VAT tick on (the Rate is the price incl. VAT). */
  inclTick?: boolean;
};

/** A blank starter row is not meaningful. */
export function meaningfulInvoiceItems(items: Array<{
  description?: string;
  extraDesc?: string;
  itemId?: string | null;
  jobId?: string;
  unitPrice?: number;
  quantity?: number;
}>): boolean {
  return items.some((line) => {
    if (String(line.description || "").trim()) return true;
    if (String(line.extraDesc || "").trim()) return true;
    if (String(line.itemId || "").trim()) return true;
    if (String(line.jobId || "").trim()) return true;
    if (Math.abs(Number(line.unitPrice) || 0) > 0.0001) return true;
    if (Math.abs((Number(line.quantity) || 0) - 1) > 0.0001) return true;
    return false;
  });
}

function lineRate(taxRateId: string, taxManual: boolean, headerFraction: number, rates: Array<{ id: string; rate: number }>): number {
  if (taxManual && taxRateId) {
    const row = rates.find((r) => r.id === taxRateId);
    if (row && Number.isFinite(Number(row.rate))) return Math.min(100, Math.max(0, Number(row.rate))) / 100;
  }
  return headerFraction;
}

/** Fresh line ids. Amounts follow the current header rate, not the source document's posted VAT. */
export function linesFromInvoiceCopy(
  source: CopyLine[],
  headerTaxId: string,
  headerFraction: number,
  rates: Array<{ id: string; rate: number }>,
): CopiedLine[] {
  return source.map((it) => {
    const taxRateId = String(it.taxRateId || "");
    const taxManual = Boolean(taxRateId && (!headerTaxId || taxRateId !== headerTaxId));
    const quantity = Number(it.quantity) || 0;
    const gross = inclRateOf(it.unitPriceIncl);
    const unitPrice = gross ?? (Number(it.unitPrice) || 0);
    const fraction = lineRate(taxRateId, taxManual, headerFraction, rates);
    const calc = gross === null ? lineAmount(quantity, unitPrice, false, fraction) : (() => {
      // Fix 487: a VAT-inclusive source line is copied as typed (the form's split shares the rounding over the lines)
      const total = money(quantity * gross);
      const amount = money(total / (1 + fraction));
      return { amount, vatAmount: money(total - amount) };
    })();
    return {
      ...(gross === null ? {} : { inclTick: true }),
      id: nid(),
      itemId: it.itemId || null,
      description: it.description || "",
      extraDesc: it.extraDesc || "",
      quantity,
      unitPrice,
      amount: calc.amount,
      vatAmount: calc.vatAmount,
      taxRateId: taxRateId || undefined,
      taxManual,
      jobId: it.jobId || "",
      incomeAccount: it.incomeAccount || "",
      incomeSource: it.incomeSource || "",
      incomeSnapshot: Boolean(it.incomeAccount),
    };
  });
}
