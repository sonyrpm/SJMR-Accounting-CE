import { useEffect, useState } from "react";
import { dismissOperation, elapsedText, percentText, remainingText, requestStop, useOperation } from "@/lib/db-operation";
import { cn } from "@/lib/utils";
import { officeBridge } from "@/lib/office-bridge";

/**
 * Status bar of a database operation (Fix 142). Running: the menu and screens are locked and the bar shows the step, the percentage
 * (or moving stripes when the work cannot be counted) and the time. Done or failed: the bar stays until it is closed and the window is free.
 */
export function OperationBar() {
  const op = useOperation();
  const running = op.phase === "running";
  // In the desktop program every window of SJMR can be minimized while the work runs; in a browser the browser itself does it.
  const minimizeAll = (officeBridge() as { minimizeAll?: () => Promise<unknown> } | undefined)?.minimizeAll;
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [running, op.id]);

  // Locked: no shortcuts, no typing behind the shield. Questions from the operation itself (PIN, confirmation) stay usable.
  useEffect(() => {
    if (!running) return;
    const block = (e: KeyboardEvent) => {
      const target = e.target as Element | null;
      if (target?.closest?.("[data-sjmr-confirm], [data-op-stop]")) return;
      e.preventDefault();
      e.stopPropagation();
    };
    const leave = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("keydown", block, true);
    window.addEventListener("keypress", block, true);
    window.addEventListener("beforeunload", leave);
    return () => {
      window.removeEventListener("keydown", block, true);
      window.removeEventListener("keypress", block, true);
      window.removeEventListener("beforeunload", leave);
    };
  }, [running]);

  if (op.phase !== "running" && op.phase !== "done" && op.phase !== "failed") return null;

  const elapsed = (op.phase === "running" ? now : op.endedAt) - op.startedAt;
  const shown = op.phase === "done" && !op.stopRequested ? 1 : op.fraction;
  const pct = percentText(shown);
  const left = op.phase === "running" ? remainingText(op.fraction, elapsed) : "";
  const stopped = op.phase === "done" && op.stopRequested;
  const tone = stopped ? "bg-[#b7791f]" : op.phase === "done" ? "bg-success" : op.phase === "failed" ? "bg-danger" : "bg-primary";
  const title = stopped ? `■ ${op.title} stopped by you` : op.phase === "done" ? `✔ ${op.title} finished` : op.phase === "failed" ? `✖ ${op.title} stopped` : op.title;
  const sub = op.phase === "running"
    ? [op.steps.length && op.stepIndex >= 0 ? `Step ${Math.min(op.stepIndex + 1, op.steps.length)} of ${op.steps.length}` : "", op.step, op.detail].filter(Boolean).join(" · ")
    : op.message;

  return (
    <>
      {running ? <div className="no-print fixed inset-0 z-[75] cursor-wait bg-black/10" aria-hidden="true" data-op-shield="" /> : null}
      <div role={op.phase === "failed" ? "alert" : "status"} aria-live="polite" data-op-bar={op.phase} className={cn("no-print fixed inset-x-0 top-0 z-[78] px-4 py-3 text-sm text-white shadow-lg", tone)}>
        <div className="flex items-center justify-between gap-3 font-semibold">
          <span>{title}</span>
          <span className="tabular-nums">{op.phase === "failed" ? (op.booksChanged === false ? "Nothing changed" : op.booksChanged ? "Check the books" : "") : pct}</span>
        </div>
        {sub ? <div className="mt-0.5 text-xs opacity-90">{sub}</div> : null}
        {op.phase !== "failed" ? (
          <div className="mt-2 h-3 overflow-hidden rounded-full bg-white/30" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={shown == null && op.phase === "running" ? undefined : Math.round((shown ?? 0) * 100)}>
            {shown == null && op.phase === "running" ? (
              <div className="h-full w-full animate-pulse rounded-full" style={{ background: "repeating-linear-gradient(45deg,#fff 0 10px,rgba(255,255,255,.45) 10px 20px)" }} />
            ) : (
              <div className="h-full rounded-full bg-white transition-[width] duration-300" style={{ width: `${Math.round((shown ?? 0) * 100)}%` }} />
            )}
          </div>
        ) : null}
        {running && op.steps.length ? (
          <ul className="mt-2 flex flex-wrap gap-1.5 text-xs">
            {op.steps.map((label, i) => (
              <li key={label} className={cn("rounded-full px-2.5 py-0.5", i < op.stepIndex ? "bg-white/55 text-ink" : i === op.stepIndex ? "bg-white font-bold text-ink" : "bg-white/20")}>{label}</li>
            ))}
          </ul>
        ) : null}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs opacity-95">
          <span>
            {op.phase === "running" ? `Elapsed ${elapsedText(elapsed)}${left ? ` · about ${left} left` : ""}` : `Took ${elapsedText(elapsed)}`}
          </span>
          {running ? (
            <span className="flex items-center gap-3">
              {op.cancellable ? (
                <button type="button" data-op-stop="" disabled={op.stopRequested} onClick={requestStop} className="rounded-md bg-white px-3 py-1 font-semibold text-ink disabled:opacity-60">
                  {op.stopRequested ? "Stopping after this batch…" : "Stop after this batch"}
                </button>
              ) : null}
              {minimizeAll ? (
                <button type="button" data-op-stop="" onClick={() => void minimizeAll().catch(() => undefined)} className="rounded-md bg-white/90 px-3 py-1 font-semibold text-ink">
                  Minimize SJMR
                </button>
              ) : null}
              <span>Menu and screens are locked until this finishes. Do not close SJMR or switch off this PC.</span>
            </span>
          ) : (
            <button type="button" onClick={dismissOperation} className="rounded-md bg-white px-3 py-1 font-semibold text-ink">Close this bar</button>
          )}
        </div>
      </div>
    </>
  );
}
