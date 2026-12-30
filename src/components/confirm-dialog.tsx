import { useEffect, useRef, useState, type RefObject } from "react";
import { Button, Card, Input } from "@/components/ui";
import { answerTyped, confirmTyped, currentTypedAsk, onTypedAsk, typedConfirmMatches } from "@/lib/typed-confirm";
import { confirmDialogOpen, focusDialogStart, registerConfirmDialog } from "@/lib/dialog-keys";

export { confirmDialogOpen };

type Handlers = {
  onConfirm: () => void;
  onCancel: () => void;
  confirmEnabled?: boolean;
  cancelAllowed?: boolean;
};

/** Enter confirms the topmost dialog once. Escape cancels. Focus stays inside it. */
export function useConfirmDialog(open: boolean, rootRef: RefObject<HTMLElement | null>, handlers: Handlers) {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  useEffect(() => {
    if (!open) return;
    const el = rootRef.current;
    if (!el) return;
    focusDialogStart(el);
    return registerConfirmDialog({
      el,
      onConfirm: () => handlersRef.current.onConfirm(),
      onCancel: () => handlersRef.current.onCancel(),
      confirmEnabled: () => handlersRef.current.confirmEnabled !== false,
      cancelAllowed: () => handlersRef.current.cancelAllowed !== false,
    });
  }, [open, rootRef]);
}

type Choice = {
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  danger: boolean;
  /** Fix 470b: the cancel button is the default (focused, Enter); the message keeps its line breaks. */
  safeDefault: boolean;
  resolve: (ok: boolean) => void;
};

let choice: Choice | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

export function confirmChoice(
  message: string,
  opts?: { title?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean; safeDefault?: boolean },
): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    if (choice) choice.resolve(false);
    choice = {
      title: opts?.title || "Please confirm",
      message,
      confirmLabel: opts?.confirmLabel || "Yes",
      cancelLabel: opts?.cancelLabel || "No",
      danger: opts?.danger === true,
      safeDefault: opts?.safeDefault === true,
      resolve,
    };
    emit();
  });
}

function answer(ok: boolean) {
  const cur = choice;
  choice = null;
  emit();
  cur?.resolve(ok);
}

export function ConfirmChoiceDialog() {
  const [, setTick] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = () => setTick((n) => n + 1);
    listeners.add(on);
    return () => {
      listeners.delete(on);
    };
  }, []);
  const ask = choice;
  useConfirmDialog(Boolean(ask), rootRef, {
    onConfirm: () => answer(true),
    onCancel: () => answer(false),
  });
  if (!ask) return null;
  return (
    <div ref={rootRef} className="fixed inset-0 z-[90] grid place-items-center bg-ink/50 p-4" data-sjmr-confirm="">
      <Card role="dialog" aria-modal="true" aria-labelledby="sjmr-confirm-title" className="w-full max-w-md">
        <h2 id="sjmr-confirm-title" className="font-semibold">{ask.title}</h2>
        <p className={ask.safeDefault ? "mt-2 whitespace-pre-line text-sm" : "mt-2 text-sm"}>{ask.message}</p>
        <div className="mt-4 flex justify-end gap-2">
          {ask.safeDefault
            ? <Button type="button" variant="primary" data-dialog-cancel="" data-dialog-initial="" onClick={() => answer(false)}>{ask.cancelLabel}</Button>
            : <Button type="button" variant="secondary" data-dialog-cancel="" onClick={() => answer(false)}>{ask.cancelLabel}</Button>}
          <Button type="button" variant={ask.danger ? "danger" : "primary"} data-dialog-confirm="" onClick={() => answer(true)}>{ask.confirmLabel}</Button>
        </div>
      </Card>
    </div>
  );
}

export { confirmTyped, typedConfirmMatches };

export function TypedConfirmDialog() {
  const [, setTick] = useState(0);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = () => { setTick((n) => n + 1); setText(""); setError(""); setBusy(false); };
    return onTypedAsk(on);
  }, []);
  const ask = currentTypedAsk();
  const ready = Boolean(ask) && !busy && typedConfirmMatches(text, ask?.expected);
  const go = async () => {
    if (!ask || !ready) return;
    setBusy(true);
    setError("");
    let err: string | null;
    try { err = await ask.submit(text.trim()); } catch (e) { err = e instanceof Error ? e.message : String(e); }
    if (currentTypedAsk() !== ask) return;
    if (err) { setError(err); setBusy(false); return; }
    answerTyped(true);
  };
  useConfirmDialog(Boolean(ask), rootRef, {
    onConfirm: () => { void go(); },
    onCancel: () => answerTyped(false),
    confirmEnabled: ready,
    cancelAllowed: !busy,
  });
  if (!ask) return null;
  return (
    <div ref={rootRef} className="fixed inset-0 z-[91] grid place-items-center bg-ink/50 p-4" data-sjmr-confirm="">
      <Card role="dialog" aria-modal="true" aria-labelledby="sjmr-typed-title" className="w-full max-w-md">
        <h2 id="sjmr-typed-title" className="font-semibold">{ask.title}</h2>
        <p className="mt-2 whitespace-pre-line text-sm">{ask.message}</p>
        <label className="mt-3 block text-sm">
          <span>{ask.label}</span>
          <Input className="mt-1" value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" spellCheck={false} disabled={busy} />
        </label>
        {ask.fill?.value ? <Button type="button" variant="secondary" className="mt-2" disabled={busy} onClick={() => { setText(ask.fill?.value || ""); setError(""); }}>{ask.fill.label}</Button> : null}
        {error ? <p role="alert" className="mt-2 text-sm text-danger">{error}</p> : null}
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="secondary" data-dialog-cancel="" disabled={busy} onClick={() => answerTyped(false)}>Cancel</Button>
          <Button type="button" variant="danger" data-dialog-confirm="" disabled={!ready} onClick={() => { void go(); }}>{busy ? "Checking…" : ask.confirmLabel}</Button>
        </div>
      </Card>
    </div>
  );
}
