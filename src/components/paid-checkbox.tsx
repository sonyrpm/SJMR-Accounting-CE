import { useId } from "react";
import { useMoneyAccounts } from "@/components/money-accounts";
import { restorePaidPayment, type PaidEntryKind, type PaidPayment } from "@/lib/paid-payment";

/** Only fills the existing payment fields. Posting remains in the document's ordinary save. */
export function PaidCheckbox({ kind, method, disabled, onChange }: {
  kind: PaidEntryKind;
  method: string;
  disabled?: boolean;
  onChange: (choice: PaidPayment) => void;
}) {
  const accounts = useMoneyAccounts();
  const group = useId();
  return (
    <fieldset className="mb-2 flex flex-wrap gap-2">
      <legend className="mb-1 text-xs font-medium">Payment status</legend>
      {[false, true].map(paid => (
        <label key={String(paid)} className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-md border border-border px-2 text-sm">
          <input type="radio" name={group} checked={paid === (method !== "CREDIT")}
            disabled={disabled || (paid && (accounts.isPending || accounts.isError))}
            onChange={() => onChange(paid ? restorePaidPayment(kind, accounts.data) : { method: "CREDIT", account: "" })} />
          {paid ? "Paid now" : "On credit"}
        </label>
      ))}
      {accounts.isError ? (
        <span className="basis-full text-xs text-danger">
          The cash and bank accounts could not be loaded, so Paid now is off.{" "}
          <button type="button" className="underline" onClick={() => void accounts.refetch()}>Try again</button>
        </span>
      ) : null}
    </fieldset>
  );
}
