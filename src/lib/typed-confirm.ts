// PSQL Phase 6: typed confirmation request store (no React, so plain .ts modules and node tests can import it).
// The dialog itself is TypedConfirmDialog in src/components/confirm-dialog.tsx.

/** The confirm button works only once text is typed, and it equals `expected` when given. */
export function typedConfirmMatches(typed: string, expected?: string): boolean {
  const t = typed.trim();
  if (!t) return false;
  return expected === undefined ? true : t === expected.trim();
}

export type TypedAsk = {
  title: string;
  message: string;
  label: string;
  confirmLabel: string;
  expected?: string;
  fill?: { label: string; value: string };
  /** Checks the typed text (for example on the main PC). Returns an error to show in the dialog, or null when accepted. */
  submit: (typed: string) => Promise<string | null>;
  resolve: (ok: boolean) => void;
};

let current: TypedAsk | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const fn of listeners) fn(); };

export function currentTypedAsk(): TypedAsk | null { return current; }
export function onTypedAsk(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }

export function confirmTyped(opts: Omit<TypedAsk, "resolve" | "confirmLabel"> & { confirmLabel?: string }): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  return new Promise((resolve) => {
    if (current) current.resolve(false);
    current = { ...opts, confirmLabel: opts.confirmLabel || "Confirm", resolve };
    emit();
  });
}

export function answerTyped(ok: boolean): void {
  const cur = current;
  current = null;
  emit();
  cur?.resolve(ok);
}
