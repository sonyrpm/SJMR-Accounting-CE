/**
 * Fix 872: "Please wait…" for everything that takes time and has no status bar of its own (that is lib/db-operation.ts). Pure store;
 * components/wait-note.tsx draws it. The newest text is shown; the note goes away with the last piece of work.
 */
export const WAIT_AFTER_MS = 1_500;

export type WaitNote = { text: string; since: number } | null;
type Work = { text: string; since: number };
const works = new Set<Work>();
const listeners = new Set<() => void>();
let shown: WaitNote = null;

function publish() {
  const list = [...works];
  // a named piece of work says more than a plain "Please wait…"
  shown = list.filter((w) => w.text !== PLAIN).at(-1) || list.at(-1) || null;
  for (const fn of [...listeners]) fn();
}

export const PLAIN = "Please wait…";
export const getWaitNote = (): WaitNote => shown;
export function subscribeWaitNote(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Shows `text` until the returned function is called; `change` puts another text in its place. */
export function beginWait(text: string = PLAIN): { end: () => void; change: (text: string) => void } {
  let work: Work = { text, since: Date.now() };
  works.add(work);
  publish();
  return {
    end: () => { if (works.delete(work)) publish(); },
    change: (next) => { if (!works.delete(work)) return; work = { text: next, since: work.since }; works.add(work); publish(); },
  };
}

/** For a request that is usually quick: the note appears only when it is still running after WAIT_AFTER_MS. Call the answer when it ended. */
export function waitWhenSlow(ms = WAIT_AFTER_MS): () => void {
  let end: (() => void) | null = null;
  const timer = setTimeout(() => { end = beginWait().end; }, ms);
  return () => { clearTimeout(timer); end?.(); };
}

/** One painted frame, so the note is on the screen before work starts that keeps the window busy. */
function painted(): Promise<void> {
  if (typeof requestAnimationFrame !== "function" || typeof document === "undefined" || document.hidden) return Promise.resolve();
  return new Promise((resolve) => {
    const late = setTimeout(resolve, 150);
    requestAnimationFrame(() => setTimeout(() => { clearTimeout(late); resolve(); }, 0));
  });
}

/** Shows `text` while `work` runs. */
export async function withWait<T>(text: string, work: () => Promise<T>): Promise<T> {
  const note = beginWait(text);
  try {
    await painted();
    return await work();
  } finally {
    note.end();
  }
}
