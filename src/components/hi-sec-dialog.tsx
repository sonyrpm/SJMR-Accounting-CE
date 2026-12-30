import { useEffect, useRef, useState } from "react";
import { Lock } from "lucide-react";
import { answerHiSecAsk, peekHiSecAsk, subscribeHiSecAsk } from "@/lib/hi-sec";
import { Button, Field, Input } from "@/components/ui";
import { useConfirmDialog } from "@/components/confirm-dialog";

export function HiSecDialog() {
  const [, setTick] = useState(0);
  const [pin, setPin] = useState("");
  const [err, setErr] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const ask = peekHiSecAsk();

  useEffect(() => subscribeHiSecAsk(() => {
    setPin("");
    setErr("");
    setTick((n) => n + 1);
  }), []);

  const words = ask?.kind === "password";
  const submit = () => {
    if (words) {
      if (!pin) { setErr("Enter the backup password."); return; }
      answerHiSecAsk(pin);
      return;
    }
    const trimmed = pin.trim();
    if (!/^\d{4,10}$/.test(trimmed)) {
      setErr("Enter the 4–10 digit Hi-Sec PIN.");
      return;
    }
    answerHiSecAsk(trimmed);
  };

  useConfirmDialog(Boolean(ask), rootRef, {
    onConfirm: submit,
    onCancel: () => answerHiSecAsk(null),
  });

  if (!ask) return null;

  return (
    <div ref={rootRef} className="fixed inset-0 z-[80] grid place-items-center bg-ink/50 p-4" data-sjmr-confirm="">
      <div className="w-full max-w-md rounded-xl border border-border bg-surface p-5 shadow-xl" role="dialog" aria-modal="true" aria-labelledby="hi-sec-title" data-shortcut-block="1">
        <div className="mb-3 flex items-center gap-2">
          <Lock className="h-5 w-5 text-primary" />
          <h2 id="hi-sec-title" className="font-display text-lg font-semibold">{ask.title}</h2>
        </div>
        <p className="mb-4 text-sm text-muted">{ask.message}</p>
        <Field label={words ? "Backup password" : "Hi-Sec PIN"}>
          <Input
            autoFocus
            data-dialog-initial=""
            type="password"
            inputMode={words ? "text" : "numeric"}
            autoComplete="off"
            value={pin}
            maxLength={words ? 200 : 10}
            placeholder={words ? "" : "4–10 digits"}
            onChange={(e) => {
              setPin(words ? e.target.value : e.target.value.replace(/\D/g, "").slice(0, 10));
              setErr("");
            }}
          />
        </Field>
        {err ? <p className="mt-2 text-sm text-danger">{err}</p> : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="secondary" data-dialog-cancel="" onClick={() => answerHiSecAsk(null)}>
            Cancel
          </Button>
          <Button type="button" variant={words ? "primary" : "danger"} data-dialog-confirm="" onClick={submit}>
            {ask.confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}