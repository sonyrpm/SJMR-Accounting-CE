import { useEffect, useState } from "react";
import { creditReasonState, saveCreditReason, type CreditReasonState } from "@/lib/server/ae-einvoice";

/**
 * Fix 630: the official reason code (BTAE-03) the e-credit note carries. SJMR guesses it from the reason text; here the user sees it
 * and may choose another (for example DL8.61.1.C for a retention, MoF guidelines 18.3.5). Saved at once; fixed once the e-credit note
 * is sent or with the provider.
 */
export function CreditReasonPicker({ id }: { id: string }) {
  const [state, setState] = useState<CreditReasonState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    creditReasonState({ data: { id } }).then((s) => { if (alive) setState(s); }).catch((e) => { if (alive) setError(e instanceof Error ? e.message : ""); });
    return () => { alive = false; };
  }, [id]);
  if (!state) return error ? <p className="text-xs text-danger">{error}</p> : null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label htmlFor={`credit-reason-${id}`} className="font-medium">Reason code (e-credit note)</label>
      <select
        id={`credit-reason-${id}`}
        aria-label="Reason code (e-credit note)"
        className="h-9 max-w-full rounded-md border border-border bg-surface px-2 text-sm"
        value={state.code}
        disabled={!state.editable || busy}
        onChange={(e) => {
          setBusy(true);
          setError("");
          saveCreditReason({ data: { id, code: e.target.value } })
            .then(setState)
            .catch((err) => setError(err instanceof Error ? err.message : "The reason code could not be saved."))
            .finally(() => setBusy(false));
        }}
      >
        {state.reasons.map((r) => <option key={r.code} value={r.code}>{r.code} - {r.label}</option>)}
      </select>
      <span className="text-xs text-muted">{state.editable ? (state.chosen ? "Chosen." : "Guessed from the reason text. Change it if it is not right.") : "Fixed: the e-credit note was sent."}</span>
      {error ? <span className="w-full text-xs text-danger">{error}</span> : null}
    </div>
  );
}
