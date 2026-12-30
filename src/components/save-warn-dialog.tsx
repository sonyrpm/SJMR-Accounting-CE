import { useRef } from "react";
import { Button, Card } from "@/components/ui";
import { useConfirmDialog } from "@/components/confirm-dialog";

/** In-app save warning. Every exit drops the hit target, then resets the save flag. */
export function SaveWarnDialog({
  open,
  message,
  onContinue,
  onCancel,
}: {
  open: boolean;
  message: string;
  onContinue: () => void;
  onCancel: () => void;
}) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const onContinueRef = useRef(onContinue);
  onCancelRef.current = onCancel;
  onContinueRef.current = onContinue;

  const releaseHitTarget = () => {
    const node = overlayRef.current;
    if (!node) return;
    node.style.pointerEvents = "none";
    node.setAttribute("inert", "");
    node.setAttribute("aria-hidden", "true");
  };

  const dismiss = () => {
    releaseHitTarget();
    onCancelRef.current();
  };

  const proceed = () => {
    releaseHitTarget();
    onContinueRef.current();
  };

  useConfirmDialog(open, overlayRef, {
    onConfirm: proceed,
    onCancel: dismiss,
  });

  if (!open) return null;
  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 grid place-items-center bg-ink/40 p-4"
      data-sjmr-warn="1"
      data-sjmr-confirm=""
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        dismiss();
      }}
      role="presentation"
    >
      <Card
        className="w-full max-w-md"
        role="dialog"
        aria-modal="true"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="font-semibold">Check before saving</h2>
        <p className="mt-2 text-sm">{message}</p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="secondary" type="button" data-dialog-cancel="" onClick={dismiss}>Cancel</Button>
          <Button type="button" data-dialog-confirm="" onClick={proceed}>Save anyway</Button>
        </div>
      </Card>
    </div>
  );
}