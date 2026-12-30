/**
 * Credit and debit notes tied to a document (Fix 92). Pure checks, no database.
 * A note linked to an invoice / bill must be for the same customer / supplier, and the notes on one document cannot add up
 * to more than the document's total. Notes with no linked document are not checked here.
 */
import { money } from "./money.ts";

export type NoteLinkInput = {
  kind: "credit" | "debit";
  noteParty: string;
  docParty: string;
  docNo: string;
  docTotal: number;
  /** Other notes already saved on this document (not counting the one being saved). */
  alreadyNoted: number;
  amount: number;
};

export function noteLinkProblem(i: NoteLinkInput): string {
  const noun = i.kind === "credit" ? "credit note" : "debit note";
  const doc = i.kind === "credit" ? "invoice" : "bill";
  const party = i.kind === "credit" ? "customer" : "vendor";
  if (i.docParty && i.noteParty && i.docParty !== i.noteParty) {
    return `This ${noun} is for a different ${party} than ${doc} ${i.docNo}. Choose the ${party} of that ${doc}, or remove the ${doc} link.`;
  }
  const left = money(Math.max(0, i.docTotal - i.alreadyNoted));
  if (money(i.amount) - left > 0.009) {
    return `The ${noun}s on ${doc} ${i.docNo} would add up to more than the ${doc}. Only ${left.toFixed(2)} is left to ${i.kind === "credit" ? "credit" : "debit"}.`;
  }
  return "";
}
