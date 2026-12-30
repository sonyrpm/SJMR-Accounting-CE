// Community Edition: COH Excel is part of the paid edition. Only the voucher text helpers stay.
import { appendChequeToDescription, requireChequeDetails } from "@/lib/cheque-desc";

export type CohSendInput = {
  /** Petty cash handovers are payments. Cash returned to the manager is a receipt. */
  kind: "receipt" | "payment" | "petty" | "expense";
  id: string;
  date: string;
  chequeDate: string;
  chequeNo: string;
  partyName: string;
  partyId: string;
  voucherNo: string;
  amount: number;
  discount: number;
  cashAccount: string;
  paymentMethod: string;
  reference?: string;
};

export function requireChequeForCoh(method: string, chequeNo: string, chequeDate: string) {
  return requireChequeDetails(method, chequeNo, chequeDate);
}

export type CohSendOptions = { fieldValues?: Record<string, string>; preview?: boolean };

const OFF = "COH Excel is part of the paid edition.";

export async function askCohFieldValues(): Promise<Record<string, string> | null> {
  throw new Error(OFF);
}

export async function sendToCohExcel(_input: CohSendInput, _extra: CohSendOptions = {}): Promise<never> {
  throw new Error(OFF);
}

export function storedVoucherDescription(base: string, chequeNo: string, chequeDate: string) {
  return appendChequeToDescription(base, chequeNo, chequeDate);
}
