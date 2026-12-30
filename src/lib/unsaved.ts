import { useEffect, useRef } from "react";

type Guard = () => boolean;
/** Fix 785: a screen may also say how to save its changes; the leave question then offers "Save & leave". */
type Saver = () => Promise<boolean | void>;

type Entry = { dirty: Guard; save?: Saver; auto?: boolean };
const guards = new Map<string, Entry>();
let skipBeforeUnload = false;

/** Fix 927: `auto` = the screen saves by itself. Leaving it first saves what still waits; the question comes only when that was refused. */
export function registerUnsaved(id: string, dirty: Guard, save?: () => Promise<boolean | void>, auto = false) {
  const entry: Entry = { dirty, save, auto };
  guards.set(id, entry);
  return () => {
    if (guards.get(id) === entry) guards.delete(id);
  };
}

function isDirty(dirty: Guard) {
  try {
    return dirty();
  } catch {
    return true; // a broken guard must not close over the user's work
  }
}

/** `scope` = only the guards whose name starts so (Fix 926: one card of a page); empty = every screen. */
export function hasUnsaved(scope = "") {
  for (const [id, g] of guards) {
    if (!id.startsWith(scope)) continue;
    try {
      if (g.dirty()) return true;
    } catch {
      /* a broken guard must not close over the user's work */
    }
  }
  return false;
}

/** True when every screen that has unsaved changes can also save them (then "Save & leave" is offered). */
export function canSaveUnsaved(scope = ask?.scope ?? "") {
  let any = false;
  for (const [id, g] of guards) {
    if (!id.startsWith(scope) || !isDirty(g.dirty)) continue;
    if (!g.save) return false;
    any = true;
  }
  return any;
}

/** Saves every screen with unsaved changes; false as soon as one of them could not save (nothing is left or discarded then). */
export async function saveAllUnsaved(scope = ask?.scope ?? ""): Promise<boolean> {
  for (const [id, g] of [...guards]) {
    if (!id.startsWith(scope) || !isDirty(g.dirty) || !g.save) continue;
    try {
      if ((await g.save()) === false) return false;
    } catch {
      return false;
    }
  }
  return !hasUnsaved(scope);
}

export function skipNextUnloadPrompt() {
  skipBeforeUnload = true;
  if (typeof window !== "undefined") window.setTimeout(() => {
    skipBeforeUnload = false;
  }, 1500);
}

let navBypass = false;

/** The next in-app navigation was already confirmed, or the draft was preserved. */
export function bypassNextNavigationGuard() {
  navBypass = true;
  if (typeof window !== "undefined") window.setTimeout(() => {
    navBypass = false;
  }, 1500);
}

export function consumeNavigationBypass() {
  if (!navBypass) return false;
  navBypass = false;
  return true;
}

export function shouldPromptUnload() {
  return !skipBeforeUnload && hasUnsaved();
}

export function discardPromptMessage(kind: "close" | "leave") {
  return kind === "close"
    ? "Discard unsaved changes and close?"
    : "Discard unsaved changes and leave this form?";
}

type Ask = { kind: "close" | "leave"; scope: string; resolve: (ok: boolean) => void };
let ask: Ask | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

export function discardAsk() {
  return ask;
}

export function subscribeDiscard(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function answerDiscard(ok: boolean) {
  const cur = ask;
  ask = null;
  emit();
  cur?.resolve(ok);
}

/** Resolves true when it is safe to leave. Cancel leaves the form untouched. */
export function askDiscard(kind: "close" | "leave", scope = ""): Promise<boolean> {
  if (!hasUnsaved(scope)) return Promise.resolve(true);
  const waiting = [...guards].filter(([id, g]) => g.auto && g.save && id.startsWith(scope) && isDirty(g.dirty));
  if (waiting.length) return Promise.all(waiting.map(([, g]) => g.save?.().catch(() => false))).then(() => (hasUnsaved(scope) ? openAsk(kind, scope) : true));
  return openAsk(kind, scope);
}

function openAsk(kind: "close" | "leave", scope: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (ask) ask.resolve(false);
    ask = { kind, scope, resolve };
    emit();
  });
}

/** Fix 926: the Settings cards that have their own Save button. Opening another Settings page asks first when one of them has changes. */
export const SETTINGS_CARD = "settings-card:";

/** `dirty` = this card has changes that are not saved. `save` answers false when it was not saved; without it only "Discard" is offered. */
export function useSettingsCardGuard(id: string, dirty: boolean, save?: Saver) {
  const now = useRef({ dirty, save });
  now.current = { dirty, save };
  const canSave = Boolean(save);
  useEffect(
    () =>
      registerUnsaved(
        `${SETTINGS_CARD}${id}`,
        () => now.current.dirty,
        canSave
          ? async () => {
              if ((await now.current.save?.()) === false) return false;
              now.current.dirty = false; // saved; the page is drawn again a moment later
              return true;
            }
          : undefined,
      ),
    [id, canSave],
  );
}

/** Editable forms report a snapshot. epoch < 0 means the record is still loading. */
export function useDraftGuard(id: string, snapshot: string, epoch: number) {
  const base = useRef(snapshot);
  const cur = useRef(snapshot);
  const epochRef = useRef(epoch);
  cur.current = snapshot;
  epochRef.current = epoch;
  useEffect(() => {
    base.current = cur.current;
  }, [epoch]);
  useEffect(() => registerUnsaved(id, () => epochRef.current >= 0 && cur.current !== base.current), [id]);
}
