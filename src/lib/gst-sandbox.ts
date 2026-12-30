/**
 * Fix 365: the file sent to the e-invoice portal's TEST system (Sandbox). WhiteBooks' test seller is a Karnataka test GSTIN and the test
 * portal only knows its own registered buyers, so the seller (and, if the administrator gave one, the buyer) of the file are replaced
 * by test values that agree with each other: same state, a pincode of that state, and a tax type (CGST + SGST or IGST) that matches.
 * Live files are never changed. Pure rules, no data is read or written here.
 */
export type SandboxDoc = {
  SellerDtls?: { Gstin?: string; Stcd?: string; Pin?: number | string };
  BuyerDtls?: { Gstin?: string; Stcd?: string; Pos?: string; Pin?: number | string };
  ItemList?: Array<{ CgstAmt?: number; SgstAmt?: number; IgstAmt?: number }>;
  ValDtls?: { CgstVal?: number; SgstVal?: number; IgstVal?: number };
};

/** A real pincode of a state's main city (test files only). */
const STATE_PIN: Record<string, number> = {
  "07": 110001, "03": 160017, "06": 122001, "08": 302001, "09": 226001, "10": 800001, "18": 781001, "19": 700001, "21": 751001,
  "23": 462001, "24": 380001, "27": 400001, "29": 560001, "30": 403001, "32": 682001, "33": 600001, "36": 500001, "37": 520001,
};
export const sandboxPin = (stateCode: string): number | undefined => STATE_PIN[stateCode];

const stateOf = (gstin: unknown): string => String(gstin ?? "").slice(0, 2);

export type SandboxResult = { doc: SandboxDoc; notes: string[]; problems: string[] };

/** Applies the test values to a copy of the file. `problems` says why the test file cannot be made consistent. */
export function applySandbox(input: SandboxDoc, test: { sellerGstin: string; buyerGstin?: string }): SandboxResult {
  const doc = JSON.parse(JSON.stringify(input)) as SandboxDoc;
  const notes: string[] = [];
  const problems: string[] = [];
  if (!doc.SellerDtls) return { doc, notes, problems };
  const sellerState = stateOf(test.sellerGstin);
  const wasIntra = stateOf(input.SellerDtls?.Gstin) === String(input.BuyerDtls?.Pos ?? input.BuyerDtls?.Stcd ?? "")
    || (input.ValDtls?.IgstVal ?? 0) === 0 && ((input.ValDtls?.CgstVal ?? 0) > 0 || (input.ValDtls?.SgstVal ?? 0) > 0);
  doc.SellerDtls.Gstin = test.sellerGstin;
  doc.SellerDtls.Stcd = sellerState;
  const pin = sandboxPin(sellerState);
  if (pin) doc.SellerDtls.Pin = pin;
  notes.push(`seller test GSTIN ${test.sellerGstin}${pin ? `, pincode ${pin}` : ""}`);
  const buyer = doc.BuyerDtls;
  if (buyer && test.buyerGstin) {
    const buyerState = stateOf(test.buyerGstin);
    buyer.Gstin = test.buyerGstin;
    buyer.Stcd = buyerState;
    buyer.Pos = buyerState;
    const bpin = sandboxPin(buyerState);
    if (bpin) buyer.Pin = bpin;
    notes.push(`buyer test GSTIN ${test.buyerGstin}${bpin ? `, pincode ${bpin}` : ""}`);
    if (wasIntra && buyerState !== sellerState) problems.push(`This invoice charges CGST and SGST (same state), but the test buyer GSTIN is in state ${buyerState} and the test seller in state ${sellerState}. Use a test buyer GSTIN of state ${sellerState}.`);
    if (!wasIntra && buyerState === sellerState) problems.push(`This invoice charges IGST (different states), but the test buyer GSTIN is in the same state ${sellerState} as the test seller. Use a test buyer GSTIN of another state.`);
  } else if (buyer) {
    if (wasIntra && stateOf(buyer.Gstin) !== sellerState) problems.push(`The test seller is in state ${sellerState}, so this CGST + SGST invoice (customer in state ${stateOf(buyer.Gstin)}) would be rejected as inter-state. Save a "Sandbox test buyer GSTIN" of state ${sellerState} in Settings, or test with an IGST invoice.`);
    notes.push("buyer left as it is (the test portal may not know this GSTIN)");
  }
  return { doc, notes, problems };
}
