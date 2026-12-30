// Fix 445: quick stock adjustment (simple form). Builds an ordinary adjustment document: the same engine,
// the same journal (Dr / Cr 12000 Cost of Goods Sold against Inventory), the same delete and history.
export const QUICK_ADJUST_ACCOUNT = "12000";
export type QuickDirection = "ADD" | "REDUCE";

export function quickAdjustDraft(input: {
  item: { id: string; unit: string; onHand: number };
  direction: QuickDirection;
  qty: number;
  unitCost: number;
  date: string;
  note: string;
  requestId: string;
}) {
  const qty = Number(input.qty);
  if (!(qty > 0)) throw new Error("Enter the quantity.");
  const add = input.direction === "ADD";
  if (add && !(Number(input.unitCost) > 0)) throw new Error("Enter the cost per unit of the stock you add.");
  const note = input.note.trim();
  return {
    clientRequestId: input.requestId,
    date: input.date,
    mode: "QUANTITY" as const,
    purpose: add ? ("SURPLUS" as const) : ("SHORTAGE" as const),
    qtyEntry: add ? ("RECEIVE" as const) : ("ISSUE" as const),
    accountCode: QUICK_ADJUST_ACCOUNT,
    customerId: "",
    jobId: "",
    memo: note ? `Quick adjustment: ${note}` : "Quick adjustment",
    taxDecision: "",
    taxNote: "",
    taxRef: "",
    acknowledgeZero: false,
    allowMixedAccounts: false,
    lines: [{
      itemId: input.item.id,
      enteredUnit: input.item.unit,
      enteredQty: qty,
      snapshotBase: input.item.onHand,
      targetValue: null,
      receiveUnitCost: add ? Number(input.unitCost) : null,
      accountCode: QUICK_ADJUST_ACCOUNT,
    }],
  };
}
