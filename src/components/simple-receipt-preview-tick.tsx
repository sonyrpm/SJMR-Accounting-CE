import { useState } from "react";
import { setReceiptSimple } from "@/lib/server/sales";

/**
 * Fix 768: "Simple receipt" tick in the print preview of a receipt that has a settlement discount.
 * Ticked, the receipt shows only Total settlement (no discount line). The choice is saved with the receipt (Print, PDF and WhatsApp
 * follow it) and remembered on the customer for the next receipt.
 */
export function SimpleReceiptPreviewTick({ receiptId, checked, canEdit, disabled, onChanged }: {
  receiptId: string;
  checked: boolean;
  canEdit: boolean;
  disabled?: boolean;
  onChanged: () => void | Promise<unknown>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const off = disabled || busy || !canEdit;
  const change = async (on: boolean) => {
    setBusy(true);
    setError("");
    try {
      await setReceiptSimple({ data: { id: receiptId, simple: on } });
      await onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the choice.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-end">
      <label
        className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm ${checked ? "border-primary bg-primary/10" : "border-border bg-surface"} ${off ? "opacity-60" : "cursor-pointer"}`}
        title={canEdit ? "Show only Total settlement. The discount stays in your books. Remembered for this customer." : "You need permission to edit receipts to change this."}
      >
        <input
          type="checkbox"
          aria-label="Simple receipt"
          data-simple-receipt
          checked={checked}
          disabled={off}
          onChange={(e) => void change(e.target.checked)}
        />
        Simple receipt
      </label>
      {error ? <span className="mt-1 max-w-64 text-xs text-danger" role="alert">{error}</span> : null}
    </div>
  );
}
