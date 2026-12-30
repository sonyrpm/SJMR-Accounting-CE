import { useState } from "react";
import { hsSuggestions } from "@/lib/hs-codes";

/** Fix 342: type a word (ro, pump, membrane, valve ...) and click a line to fill the HS code box. The code is the 6-digit international HS code. */
export function HsCodeHelper({ onPick }: { onPick: (code: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  if (!open) {
    return (
      <button type="button" className="mt-1 text-xs font-medium text-primary underline" onClick={() => setOpen(true)}>
        Find the HS code (RO and water-treatment equipment)
      </button>
    );
  }
  const rows = hsSuggestions(q);
  return (
    <div className="mt-2 rounded-md border border-border bg-sunken p-2" data-testid="hs-helper">
      <div className="flex gap-2">
        <input
          className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm"
          placeholder="Search: ro, pump, membrane, valve, tank, meter ..."
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoFocus
        />
        <button type="button" className="px-2 text-sm text-muted" onClick={() => setOpen(false)}>
          Close
        </button>
      </div>
      <ul className="mt-2 max-h-56 space-y-1 overflow-y-auto">
        {rows.map((s) => (
          <li key={s.code}>
            <button
              type="button"
              className="w-full rounded-md border border-border bg-surface px-2 py-1 text-left text-sm hover:bg-sunken"
              onClick={() => {
                onPick(s.code);
                setOpen(false);
                setQ("");
              }}
            >
              <span className="font-mono font-semibold">{s.code.slice(0, 4)}.{s.code.slice(4)}</span> <span className="font-medium">{s.name}</span>
              <span className="block text-xs text-muted">{s.hint}</span>
            </button>
          </li>
        ))}
        {!rows.length ? <li className="px-1 text-sm text-muted">Nothing found. Type the code yourself.</li> : null}
      </ul>
      <p className="mt-2 text-xs text-muted">International 6-digit HS codes. Your customs broker may add digits for the national tariff; the class of a given machine can depend on how it is built and sold, so confirm important items.</p>
    </div>
  );
}
