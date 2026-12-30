import { money } from "@/lib/money";

export type PartyAdvanceWarning = {
  advance: number;
  projected: number;
  message: string;
};

/**
 * Positive currentDue means the party still owes (customer) or is still owed (supplier).
 * previousEffect is this voucher's old cash+discount already included in currentDue.
 * Call with previousEffect 0 when currentDue has already had that old effect removed.
 */
export function partyAdvanceWarning(input: {
  side: "customer" | "supplier";
  partyName: string;
  currentDue: number;
  cash: number;
  /** Everything settled without cash; withheld = the part of it that is tax kept back (Fix 957). */
  discount: number;
  withheld?: number;
  previousEffect?: number;
  currency?: string;
}): PartyAdvanceWarning | null {
  const due = money(input.currentDue);
  const effect = money(money(input.cash) + money(input.discount));
  const previous = money(input.previousEffect || 0);
  const netNew = money(effect - previous);
  const projected = money(due - netNew);
  if (projected >= -0.009) return null;
  if (money(projected - due) >= -0.009) return null;
  const advance = money(-projected);
  const currency = input.currency || "AED";
  const name = input.partyName.trim() || (input.side === "customer" ? "this customer" : "this supplier");
  const held = money(input.withheld || 0), plain = money(money(input.discount) - held);
  const more = `${plain > 0 ? ` plus discount ${currency} ${plain.toFixed(2)}` : ""}${held > 0 ? ` plus tax kept back ${currency} ${held.toFixed(2)}` : ""}`;
  const message = input.side === "customer"
    ? `This receipt exceeds the amount due from ${name}. Current due ${currency} ${due.toFixed(2)}. Received ${currency} ${money(input.cash).toFixed(2)}${more}. Posting will leave a customer credit/advance of ${currency} ${advance.toFixed(2)}. Do you want to continue?`
    : `This payment exceeds the amount due to ${name}. Current due ${currency} ${due.toFixed(2)}. Paid ${currency} ${money(input.cash).toFixed(2)}${more}. Posting will leave a supplier advance of ${currency} ${advance.toFixed(2)}. Do you want to continue?`;
  return { advance, projected, message };
}
