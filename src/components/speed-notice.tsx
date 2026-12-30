import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AUTO_DELAY_MS, autoSpeedDue, autoSpeedOn, readAutoAt, speedNotice, writeAutoAt, type SpeedNoticeText } from "@/lib/auto-speed";
import { lanAuthHeaders } from "@/lib/lan-sql";
import { LEVEL_COLOR, runSpeedTest } from "@/lib/speed-test";

/**
 * Fix 303: a few seconds after sign-in on a phone or another PC, five tiny requests measure the way to the main PC. When it is slow, this small
 * message says so (and why it may be), once. Never on the main PC itself. The switch is in Settings > Display > Network speed test.
 */
export function SpeedNotice() {
  const [note, setNote] = useState<SpeedNoticeText | null>(null);
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        if (!autoSpeedOn() || !autoSpeedDue(readAutoAt(), Date.now())) return;
        const { isClientOfMainPc } = await import("@/lib/server-fn-client");
        if (!(await isClientOfMainPc())) return;
        writeAutoAt(Date.now());
        const result = await runSpeedTest((url, init) => fetch(url, init), await lanAuthHeaders(), undefined, undefined, { quick: true });
        const text = speedNotice(result);
        if (!cancelled && text) setNote(text);
      } catch {
        /* a check that cannot run says nothing: the Reconnecting bar covers real failures */
      }
    }, AUTO_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);
  if (!note) return null;
  const color = LEVEL_COLOR[note.level];
  return (
    <div role="status" aria-live="polite" data-speed-notice="" className="fixed inset-x-3 bottom-20 z-[60] rounded-xl border border-border bg-surface p-3 shadow-lg md:inset-x-auto md:bottom-4 md:right-4 md:w-96" style={{ borderLeft: `4px solid ${color}` }}>
      <div className="text-sm font-semibold" style={{ color }}>{note.title}</div>
      <p className="mt-1 text-xs text-muted">{note.body}</p>
      <div className="mt-2 flex gap-2">
        <Link to="/settings" className="rounded-md border border-border px-3 py-1 text-xs font-medium">Speed test</Link>
        <button type="button" className="rounded-md px-3 py-1 text-xs text-muted" onClick={() => setNote(null)}>Dismiss</button>
      </div>
    </div>
  );
}
