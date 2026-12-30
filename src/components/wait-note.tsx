import { useEffect, useState, useSyncExternalStore } from "react";
import { getWaitNote, subscribeWaitNote } from "@/lib/wait-note";
import { connectionTrouble, getRequestHealth, subscribeRequestHealth } from "@/lib/request-health";
import { useOperation } from "@/lib/db-operation";

/** Fix 872: a small "Please wait…" with a turning ring. Nothing is locked. The status bar of a backup or the connection bar replaces it. */
export function WaitNote() {
  const note = useSyncExternalStore(subscribeWaitNote, getWaitNote, getWaitNote);
  const health = useSyncExternalStore(subscribeRequestHealth, getRequestHealth, getRequestHealth);
  const op = useOperation();
  const [now, setNow] = useState(0);
  const on = Boolean(note);
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [on]);
  if (!note || op.phase === "running" || connectionTrouble(health)) return null;
  const seconds = Math.floor((now - note.since) / 1000);
  return (
    <div role="status" aria-live="polite" data-wait-note="" className="no-print pointer-events-none fixed inset-x-0 top-14 z-[92] flex justify-center px-4">
      <div className="flex max-w-full items-center gap-3 rounded-xl border border-border bg-surface px-4 py-2.5 text-sm font-medium text-fg shadow-lg">
        {/* turned by the graphics part of the window, so it keeps turning while the window itself is busy */}
        <span aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-primary border-t-transparent will-change-transform" />
        <span className="min-w-0">{note.text}</span>
        {seconds >= 5 ? <span aria-hidden="true" className="tabular-nums text-muted">{seconds} s</span> : null}
      </div>
    </div>
  );
}
