import { useState } from "react";
import { Copy } from "lucide-react";
import { confirmChoice } from "@/components/confirm-dialog";
import { Button } from "@/components/ui";
import { lastInvoice } from "@/lib/server/last-invoice";
import { useApp } from "@/lib/use-app";
import { formatCurrency } from "@/lib/utils";

/**
 * Fix 854: in the top bar of a new invoice on the PC. With a customer chosen the lines of that customer's last invoice are copied;
 * without one the last invoice of the company is copied with its customer, after a question.
 */
export function CopyLastInvoice({ customerId, onLines, onWhole, onNote }: { customerId: string; onLines: (invoiceId: string) => Promise<void>; onWhole: (invoiceId: string) => void; onNote: (text: string) => void }) {
  const { settings, can } = useApp();
  const [busy, setBusy] = useState(false);
  if (!settings || !can("invoices", "view")) return null;
  const copy = async () => {
    setBusy(true); onNote("");
    try {
      const last = await lastInvoice({ data: { customerId } });
      if (!last) onNote(customerId ? "This customer has no invoice yet." : "There is no invoice to copy yet.");
      else if (customerId) await onLines(last.id);
      else if (await confirmChoice(`Copy invoice ${last.no} of ${last.customer} (${formatCurrency(last.total)})? The date and number are new. What is typed in this form is replaced.`, { title: "Copy last invoice", confirmLabel: "Yes, copy", cancelLabel: "No" })) onWhole(last.id);
    } catch (e) { onNote(e instanceof Error ? e.message : "The invoice could not be copied."); }
    finally { setBusy(false); }
  };
  return <Button type="button" variant="secondary" className="hidden sm:inline-flex" disabled={busy} title="Copies the last invoice of the chosen customer, or the very last invoice when no customer is chosen" onClick={() => void copy()} data-copy-last=""><Copy className="h-4 w-4" /> Copy last invoice</Button>;
}
