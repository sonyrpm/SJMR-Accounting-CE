import { useEffect, useRef, useState } from "react";
import { previewNextNumber, skipNextVoucherNumber } from "@/lib/server/doc-numbers";
import { confirmChoice } from "@/components/confirm-dialog";
import { Button } from "@/components/ui";
import { useBooksChangedTick } from "@/lib/books-changed-client";

const emptyPreview = { no: "", warning: "" };

/** Read-only next number. Saving assigns the number then, so another PC can take this one first. */
export function useNextDocNo(kind: string | null, docDate?: string) {
  const [preview, setPreview] = useState({ kind, docDate, ...emptyPreview });
  // Fix 694: another save (here or in another window) takes a number, so the preview is read again.
  const booksTick = useBooksChangedTick();
  useEffect(() => {
    if (!kind) return;
    let live = true;
    previewNextNumber({ data: { kind, docDate } })
      .then((row) => {
        if (live) setPreview({ kind, docDate, ...row });
      })
      .catch(() => {
        if (live) setPreview({ kind, docDate, ...emptyPreview });
      });
    return () => {
      live = false;
    };
  }, [kind, docDate, booksTick]);
  const current = preview.kind === kind && preview.docDate === docDate ? preview : emptyPreview;
  return {
    no: current.no,
    warning: current.warning,
    setPreview: (row: typeof emptyPreview) => setPreview({ kind, docDate, no: row.no, warning: row.warning }),
  };
}

type HintProps = {
  kind: string | null;
  label?: string;
  docDate?: string;
  allowSkip?: boolean;
  disabled?: boolean;
};

export function NextDocHint({ kind, label = "Next number", docDate, allowSkip, disabled }: HintProps) {
  const { no, warning, setPreview } = useNextDocNo(kind, docDate);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null);
  const pending = useRef(false);
  const canSkip = allowSkip && Boolean(docDate) && (kind === "receipt" || kind === "vendorPayment");
  const current = useRef({ no, docDate, kind, canSkip, disabled });
  current.current = { no, docDate, kind, canSkip, disabled };

  async function skipNumber() {
    if (!kind || !docDate || pending.current || !canSkip || disabled) return;
    pending.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const confirmed = await confirmChoice(
        `Skip ${no}? This will leave a gap in your company’s automatic voucher numbering, even if you close this form without saving.`,
        { title: "Skip voucher number", confirmLabel: "Skip number", cancelLabel: "Cancel", danger: true, safeDefault: true },
      );
      const latest = current.current;
      if (!confirmed || !latest.canSkip || latest.disabled || latest.no !== no || latest.docDate !== docDate || latest.kind !== kind) return;
      const result = await skipNextVoucherNumber({ data: { kind, docDate, expectedNo: no } });
      if (current.current.docDate !== docDate || current.current.kind !== kind) return;
      setPreview(result);
      setFeedback({
        message: result.skipped ? `${result.skipped} skipped.` : "The next number has changed. Review the updated preview before skipping.",
      });
    } catch (error) {
      setFeedback({ message: error instanceof Error ? error.message : "Could not skip the voucher number.", error: true });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  if (!kind || !no) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <p className="text-xs text-muted">
        {label}: <span className="font-medium text-fg">{no}</span>
        {warning ? <span className="mt-1 block text-amber-800">{warning}</span> : null}
        <span className="block">Shown as a preview. The number on the saved document is the one assigned at save.</span>
      </p>
      {canSkip ? <Button type="button" variant="secondary" disabled={busy || disabled} onClick={() => void skipNumber()}>Skip number</Button> : null}
      {feedback ? <p className={`w-full text-xs ${feedback.error ? "text-danger" : "text-muted"}`} role={feedback.error ? "alert" : "status"}>{feedback.message}</p> : null}
    </div>
  );
}
