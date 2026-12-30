/**
 * Fix 715: the "Use default description" box on the Receipt and Payment screens.
 * The preview shown before saving, and the small state machine that decides what the box does. The saved text is always built by the
 * server after posting (same builder the print uses, Fix 695); the preview only has no voucher number and uses balances as typed.
 */
import { appendChequeToDescription } from "./cheque-desc.ts";
import { moneyDecimals } from "./money.ts";
import { voucherDefaultDescription, type VoucherDesign } from "./voucher-design.ts";

export type DefaultDescPreviewInput = {
  kind: "receipt" | "payment";
  design: VoucherDesign | undefined;
  party: string;
  /** Empty while the voucher is not saved yet. */
  no: string;
  method: string;
  date: string;
  amount: number;
  currency?: string | null;
  /** Party balance after this voucher posts, when known. */
  partyBalanceAfter?: number;
  /** Documents the voucher is applied to, with what remains on each after it. */
  documents: ReadonlyArray<{ documentNo: string; remainingBalance?: number }>;
  chequeNo?: string;
  chequeDate?: string;
};

/** The text the box copies in. Empty until a customer or supplier is chosen. */
export function previewDefaultDescription(input: DefaultDescPreviewInput): string {
  const party = input.party.trim();
  if (!party) return "";
  if (input.design?.useDefaultDescription) {
    const text = voucherDefaultDescription(input.design, party, input.no, input.method, {
      kind: input.kind, allocations: input.documents, date: input.date, amount: input.amount,
      currency: input.currency, decimals: moneyDecimals(), partyBalance: input.partyBalanceAfter,
    });
    if (!text) return "";
    const [first, ...rest] = text.split("\n");
    return [appendChequeToDescription(first, input.chequeNo || "", input.chequeDate || ""), ...rest].join("\n");
  }
  const word = input.kind === "receipt" ? "Receipt" : "Payment";
  return appendChequeToDescription(`${word} ${input.no} — ${party}`.replace(/\s+/g, " ").trim(), input.chequeNo || "", input.chequeDate || "");
}

export type DefaultDescState = {
  /** The tick box. */
  useDefault: boolean;
  /** What is in the Description field. */
  text: string;
  /** The text this box last copied in; "" when nothing was copied. */
  copied: string;
};

export function startDefaultDesc(useDefault: boolean, text = ""): DefaultDescState {
  return { useDefault, text, copied: "" };
}

/** The user ticks or unticks the box. */
export function setDefaultTick(state: DefaultDescState, checked: boolean, preview: string): DefaultDescState {
  if (checked) {
    // Never wipes text the user typed: the default is copied in only over a blank field or an earlier copy.
    const replaceable = state.text.trim() === "" || (state.copied !== "" && state.text === state.copied);
    return replaceable ? { useDefault: true, text: preview, copied: preview } : { ...state, useDefault: true };
  }
  const untouched = state.copied !== "" && state.text === state.copied;
  return { useDefault: false, text: untouched ? "" : state.text, copied: "" };
}

/** The party, invoices or bills changed: an unedited copy follows them. */
export function followDefault(state: DefaultDescState, preview: string): DefaultDescState {
  if (!state.useDefault || state.copied === "" || state.text !== state.copied || preview === state.copied) return state;
  return { ...state, text: preview, copied: preview };
}

export function typeDefaultDesc(state: DefaultDescState, text: string): DefaultDescState {
  return { ...state, text };
}

/** The saved voucher's own text (after a save, or when an existing voucher loads). */
export function loadDefaultDesc(state: DefaultDescState, text: string): DefaultDescState {
  return { ...state, text, copied: "" };
}

/** What goes to the server: an unedited copy goes as blank, so the server builds the final default with the real number and balances. */
export function descriptionToSave(state: DefaultDescState): string {
  if (state.copied !== "" && state.text === state.copied) return "";
  return state.text.trim();
}
