import { CreditBar } from "@/components/credit-bar";
import { Field, Input } from "@/components/ui";
import { partyTermsLabel } from "@/lib/payment-terms";

export type PartyTermsForm = { payment_terms_days: string; payment_terms_label: string; credit_limit: string };

export const emptyPartyTerms: PartyTermsForm = { payment_terms_days: "", payment_terms_label: "", credit_limit: "" };

/** The saved party values as form text (none = empty). */
export function partyTermsForm(p: { payment_terms_days?: number | null; payment_terms_label?: string; credit_limit?: number | null }): PartyTermsForm {
  return {
    payment_terms_days: p.payment_terms_days == null ? "" : String(p.payment_terms_days),
    payment_terms_label: p.payment_terms_label || "",
    credit_limit: p.credit_limit == null ? "" : String(p.credit_limit),
  };
}

/**
 * Fix 406: payment terms (credit days and a label) and a credit limit on a customer or supplier. New invoices / bills get
 * their due date from the days. What happens above the limit is chosen in Settings > Sales & purchases (Fix 934, customers); a
 * vendor's limit is only shown. `balance` = the balance now, for the bar below the limit.
 */
export function PartyTermsFields({ value, onChange, balance }: { value: PartyTermsForm; onChange: (next: PartyTermsForm) => void; balance?: number | null }) {
  const days = value.payment_terms_days.trim() === "" ? null : Number(value.payment_terms_days);
  const hint = days != null && Number.isInteger(days) && days >= 0 ? partyTermsLabel(days, "") : "";
  return (
    <>
      <Field label="Payment terms (days)">
        <Input type="number" min={0} max={999} step={1} inputMode="numeric" value={value.payment_terms_days} placeholder="None"
          onChange={(e) => onChange({ ...value, payment_terms_days: e.target.value })} />
      </Field>
      <Field label="Payment terms label">
        <Input value={value.payment_terms_label} maxLength={60} placeholder={hint || "e.g. Net 30"}
          onChange={(e) => onChange({ ...value, payment_terms_label: e.target.value })} />
      </Field>
      <Field label="Credit limit">
        <Input type="number" min={0} step="0.01" inputMode="decimal" value={value.credit_limit} placeholder="No limit"
          onChange={(e) => onChange({ ...value, credit_limit: e.target.value })} />
      </Field>
      {balance != null && Number(value.credit_limit) > 0 ? <div className="sm:col-span-2"><CreditBar balance={balance} limit={Number(value.credit_limit)} /></div> : null}
    </>
  );
}
