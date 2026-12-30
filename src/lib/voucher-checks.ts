import { requireChequeDetails } from "@/lib/cheque-desc";
import { money } from "@/lib/money";

export type VoucherParty = "customer" | "vendor";

/** Non-mutating checks that match the receipt and payment save rules. */
export function voucherFieldError(input: {
  party: VoucherParty;
  partyId: string;
  amount: unknown;
  discount: unknown;
  method: string;
  cashAccount: string;
  chequeNo: string;
  chequeDate: string;
  manual?: boolean;
  manualNo?: string;
  manualLabel?: "Receipt" | "Payment";
}): string {
  if (!String(input.partyId || "").trim()) {
    return input.party === "customer" ? "Customer is required" : "Vendor is required";
  }
  const amount = money(input.amount);
  const discount = money(input.discount);
  if (amount <= 0 && discount <= 0) return "Amount must be greater than zero";
  if (input.manual && !String(input.manualNo || "").trim()) {
    return input.manualLabel === "Receipt" ? "Receipt number is required." : "Payment number is required.";
  }
  const method = String(input.method || "CASH");
  const cash = String(input.cashAccount || "").trim();
  if ((method === "CASH" || method === "PDC") && !cash) {
    if (input.party === "customer" && method === "PDC") return "Choose the PDC account (P.D.C Receivable).";
    return "Choose a cash account. Add cash accounts under Banking > Cash.";
  }
  if (method === "BANK_TRANSFER" && !cash && amount > 0) return "Choose a bank account.";
  return requireChequeDetails(method, input.chequeNo, input.chequeDate);
}
