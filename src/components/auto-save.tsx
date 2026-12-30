import { useEffect, useReducer, useRef, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { Check } from "lucide-react";
import { AutoSaver, isTypingBox, type AutoSaveSpec, type ChangeOptions, type Values } from "@/lib/auto-save";
import { registerUnsaved } from "@/lib/unsaved";
import { cn } from "@/lib/utils";

/**
 * Fix 927: one settings page or card that saves by itself. `id` names it for the question when the screen is left.
 * `change` knows by itself whether the change comes from a box in which somebody types; put `area` on the element around the boxes.
 */
export function useAutoSave(id: string, spec: AutoSaveSpec) {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const ref = useRef<AutoSaver | null>(null);
  ref.current ??= new AutoSaver(spec);
  const saver = ref.current;
  saver.setSpec(spec);
  useEffect(() => {
    const off = saver.subscribe(draw);
    const unguard = registerUnsaved(id, () => saver.dirty || saver.busy, () => saver.settle(), true);
    return () => {
      off();
      unguard();
    };
  }, [id, saver]);
  const change = (patch: Values, options: ChangeOptions = {}) =>
    saver.change(patch, { typing: isTypingBox(document.activeElement as HTMLInputElement | null), ...options });
  return { saver, change, area: autoSaveArea(saver) };
}

/** Leaving a box, or Enter in it, saves it. */
export function autoSaveArea(saver: AutoSaver) {
  return {
    "data-auto-save": "",
    onBlur: (event: FocusEvent<HTMLElement>) => {
      if (isTypingBox(event.target as unknown as HTMLInputElement)) saver.release();
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === "Enter" && !event.nativeEvent.isComposing && (event.target as HTMLElement).tagName === "INPUT") saver.release();
    },
  };
}

/** Beside one setting: "Saved · Undo" for a moment, or the reason why it was not saved. */
export function SaveMark({ saver, at }: { saver: AutoSaver; at: string }): ReactNode {
  const reason = saver.errorAt(at);
  if (reason) return <span role="alert" data-save-error={at} className="text-xs font-semibold text-danger">Not saved: {reason}</span>;
  if (saver.savingAt(at)) return <span data-save-mark="" className="shrink-0 text-xs text-muted">Saving…</span>;
  if (!saver.markAt(at)) return null;
  return (
    <span role="status" data-save-mark={at} className="inline-flex shrink-0 items-center gap-1.5 text-xs font-semibold text-success">
      <Check aria-hidden="true" className="h-3.5 w-3.5" />Saved
      <button type="button" className="font-semibold text-primary underline underline-offset-2" onClick={(event) => { event.preventDefault(); saver.undo(at); }}>Undo</button>
    </span>
  );
}

/** One line for a whole card: the last saved change, or what is not saved. Nothing is shown while there is nothing to say. */
export function SaveNote({ saver }: { saver: AutoSaver }): ReactNode {
  const at = saver.lastMark();
  const reasons = [...new Set(saver.reasons())];
  if (!at && !reasons.length) return null;
  return (
    <div className="space-y-1" data-save-note>
      {reasons.map((reason) => <p key={reason} role="alert" data-save-error className="text-sm font-semibold text-danger">Not saved: {reason}</p>)}
      {saver.dirty && reasons.length ? <NotSavedButtons saver={saver} /> : null}
      {at && !reasons.length ? <SaveMark saver={saver} at={at} /> : null}
    </div>
  );
}

/**
 * For a long page: always in view at the bottom of the window (above the phone bar). It says what is not saved, with a way out.
 * `note` = also "Saved · Undo" and the reason of a choice that went back, for a page that has no marks beside its fields.
 */
export function SaveBar({ saver, note = false }: { saver: AutoSaver; note?: boolean }): ReactNode {
  const waiting = saver.problems();
  const reasons = [...new Set(note ? saver.reasons() : waiting.map(([, reason]) => reason))];
  const at = note && !reasons.length ? saver.lastMark() : null;
  if (!reasons.length && !at) return null;
  return (
    <div className="no-print pointer-events-none fixed inset-x-0 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-40 flex justify-center px-3 md:bottom-4" data-save-note>
      <div className={cn("pointer-events-auto flex max-w-2xl flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border bg-surface px-4 py-2.5 text-sm shadow-lg", reasons.length ? "border-danger" : "border-border")}
        role={reasons.length ? "alert" : undefined} data-not-saved={reasons.length ? "" : undefined}>
        {reasons.length ? (
          <>
            <p className="min-w-0"><b className="text-danger">{waiting.length > 1 ? `${waiting.length} settings are not saved.` : "1 setting is not saved."}</b> {reasons.join(" ")}</p>
            {waiting.length ? <NotSavedButtons saver={saver} /> : null}
          </>
        ) : <SaveMark saver={saver} at={at!} />}
      </div>
    </div>
  );
}

function NotSavedButtons({ saver }: { saver: AutoSaver }) {
  return (
    <span className="inline-flex flex-wrap gap-3 text-sm font-semibold text-primary">
      <button type="button" className="underline-offset-4 hover:underline" disabled={saver.busy} onClick={() => void saver.retry()}>Try again</button>
      <button type="button" className="underline-offset-4 hover:underline" disabled={saver.busy} onClick={() => saver.discard()}>Use the saved value</button>
    </span>
  );
}
