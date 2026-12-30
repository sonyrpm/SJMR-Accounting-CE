import { useState } from "react";
import { serviceCodeSuggestions } from "@/lib/service-item";

/** Fix 460: type a word (maintenance, repair, installation, ro ...) and click a line to fill the service code box. Suggestions only. */
export function ServiceCodeHelper({ onPick }: { onPick: (code: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  if (!open) {
    return (
      <button type="button" className="mt-1 text-xs font-medium text-primary underline" onClick={() => setOpen(true)}>
        Find the service code (maintenance, repair, installation)
      </button>
    );
  }
  const rows = serviceCodeSuggestions(q);
  return (
    <div className="mt-2 rounded-md border border-border bg-sunken p-2" data-testid="service-code-helper">
      <div className="flex gap-2">
        <input
          className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm"
          placeholder="Search: maintenance, repair, installation, ro, household ..."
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
              onClick={() => { onPick(s.code); setOpen(false); setQ(""); }}
            >
              <span className="font-mono font-semibold">{s.code}</span> <span className="font-medium">{s.name}</span>
              <span className="block text-xs text-muted">{s.hint}</span>
            </button>
          </li>
        ))}
        {!rows.length ? <li className="px-1 text-sm text-muted">Nothing found. Type the code yourself.</li> : null}
      </ul>
      <p className="mt-2 text-xs text-muted">Service codes of group 9987 (maintenance, repair and installation). Suggestions only: confirm with your tax adviser.</p>
    </div>
  );
}
