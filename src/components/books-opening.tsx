import { useEffect, useState } from "react";
import { openingNote } from "@/lib/opening-note";

export type OpeningStep = { label: string; state: "wait" | "run" | "done" | "failed"; detail?: string };

export function openingPercent(steps: OpeningStep[]): number {
  if (!steps.length) return 0;
  const done = steps.filter((step) => step.state === "done" || step.state === "failed").length;
  return Math.round((done / steps.length) * 100);
}

/** Shown once after sign-in, instead of the dashboard painting one card at a time. */
export function BooksOpening({ steps, onRetry }: { steps: OpeningStep[]; onRetry?: () => void }) {
  const pct = openingPercent(steps);
  const current = steps.find((step) => step.state === "run") || steps.find((step) => step.state === "wait");
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(() => setSecs(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const note = openingNote(secs);
  const failed = steps.filter((step) => step.state === "failed");
  return (
    <div className="mx-auto w-full max-w-lg rounded-xl border border-border bg-surface p-8 shadow-[0_8px_30px_rgba(20,32,43,0.06)]">
      <h1 className="font-display text-2xl font-semibold">Opening the books</h1>
      <p className="mt-2 text-sm text-muted">{current ? current.label : "Ready"}</p>
      <div className="mt-5 flex items-center gap-3">
        <div className="h-2 flex-1 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
          <div className="h-full rounded-full bg-primary transition-[width] duration-300" style={{ width: `${pct}%` }} />
        </div>
        <span className="w-12 text-right text-sm font-semibold tabular-nums">{pct}%</span>
      </div>
      <ul className="mt-5 space-y-2 text-sm">
        {steps.map((step) => (
          <li key={step.label}>
            <div className="flex items-center justify-between gap-3">
              <span className={step.state === "run" ? "font-medium" : "text-muted"}>{step.label}</span>
              <span className={step.state === "failed" ? "text-danger" : step.state === "done" ? "text-success" : "text-muted"}>
                {step.state === "done" ? "Done" : step.state === "failed" ? "Could not load" : step.state === "run" ? "Loading" : "Waiting"}
              </span>
            </div>
            {step.state === "failed" && step.detail ? <p className="mt-0.5 text-xs text-danger">{step.detail}</p> : null}
          </li>
        ))}
      </ul>
      {note ? <p className="mt-4 text-sm text-muted" role="status">{note}</p> : null}
      {failed.length > 0 && onRetry ? (
        <button type="button" className="mt-4 rounded-md border border-border px-3 py-1.5 text-sm font-medium hover:bg-sunken" onClick={onRetry}>Try the failed steps again</button>
      ) : null}
      <p className="mt-5 text-xs text-muted">Nothing is being posted. This screen stays until the first figures are ready.</p>
    </div>
  );
}
