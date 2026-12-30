import { money, moneyHalfUnit } from "@/lib/money";
import { shareForReturn } from "@/lib/round-off";
import { inclusiveReturn, netUnitPrice, type CreditedReturn } from "@/lib/incl-vat-split";

export type CreditReturnLine = {
  id: string; itemId: string; description: string; extraDesc: string; unit: string;
  quantity: number; returnedQuantity: number; availableQuantity: number;
  unitPrice: number; amount: number; vatAmount: number;
  /** Fix 487: the invoice line was typed incl. VAT (its net + VAT is the agreed gross). */
  inclusive?: boolean;
  credited?: CreditedReturn;
};
export type CreditReturnSource = {
  id: string; invoiceNo: string; date: string; total: number; credited: number; availableCredit: number;
  roundOffAmount: number; creditedRoundOff: number; placeOfSupplyId: string; jobId: string;
  vatKind: string; vatRatePct: number | null; lines: CreditReturnLine[];
};

/** Prorate the invoice's saved amounts; tax and posting remain owned by the save handler. */
export function creditReturnAmounts(source: CreditReturnSource | null, quantities: Record<string, number>) {
  const items = (source?.lines || []).filter(line => quantities[line.id] > 0).map(line => {
    // Fix 487: a VAT-inclusive line returns its agreed gross pro rata (VAT = gross part - net part)
    const incl = line.inclusive ? inclusiveReturn(line.amount, line.vatAmount, quantities[line.id], line.quantity, line.credited) : null;
    return {
      itemId: line.itemId, invoiceItemId: line.id, description: line.description, extraDesc: line.extraDesc,
      quantity: quantities[line.id], unitPrice: incl ? netUnitPrice(incl.net, quantities[line.id]) : line.unitPrice,
      amount: incl ? incl.net : money(line.amount * quantities[line.id] / line.quantity),
      vatAmount: incl ? incl.vat : money(line.vatAmount * quantities[line.id] / line.quantity),
    };
  });
  const net = money(items.reduce((sum, line) => sum + line.amount, 0));
  const tax = money(items.reduce((sum, line) => sum + line.vatAmount, 0));
  const gross = money(net + tax);
  const base = source ? money(source.total - source.roundOffAmount) : 0;
  const estimate = source && base > 0 ? money(gross + money(source.roundOffAmount * gross / base)) : gross;
  const round = source ? shareForReturn(source.roundOffAmount, source.total, estimate, source.credited, source.creditedRoundOff) : 0;
  const total = money(gross + round);
  const invalidQuantity = Boolean(source?.lines.some(line => !Number.isFinite(quantities[line.id] ?? 0)
    || (quantities[line.id] || 0) < 0 || (quantities[line.id] || 0) > line.availableQuantity + 0.0000001));
  const exceedsCredit = Boolean(source && total - source.availableCredit > moneyHalfUnit());
  return { items, net, tax, round, total, invalidQuantity, exceedsCredit };
}
