import { useState } from "react";
import { Alert, Button } from "@/components/ui";
import { pcCheckRequest, type PcCheckAnswer } from "@/lib/companies";

/** About > Check this PC. Advice only: whether this PC has enough memory, processor and disk for SJMR to run smoothly. Never blocks anything. */
export function PcCheckPanel({ compact = false }: { compact?: boolean } = {}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PcCheckAnswer | null>(null);
  const run = async () => {
    setBusy(true);
    try { setResult(await pcCheckRequest()); } finally { setBusy(false); }
  };
  // "fine" is green; advice and warnings are amber (nothing here is an error)
  const tone = result?.level === "ok" ? "success" : "warn";
  return (
    <section className={compact ? "min-w-0 space-y-2" : "mt-4 space-y-2 border-t border-border pt-4"} data-pc-check>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!compact ? <h3 className="text-sm font-semibold">Check this PC</h3> : null}
        <Button variant="secondary" className={compact ? "min-h-8 px-3 py-1 text-xs" : undefined} disabled={busy} onClick={() => void run()}>{busy ? "Checking…" : result ? "Check again" : "Check this PC"}</Button>
      </div>
      {!compact ? <p className="text-xs text-muted">Advice only. It looks at memory, processor, disk and Windows and tells you whether SJMR will run smoothly on this PC.</p> : null}
      {result ? (
        <div className="space-y-2">
          <Alert tone={tone}>{result.summary}</Alert>
          {result.advice.length > 0 ? (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {result.advice.map((a, i) => <li key={i} className={a.level === "warn" ? "font-medium" : ""}>{a.text}</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
