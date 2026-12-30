/** Fix 957: "Tax kept back" on a receipt or vendor payment. Shown only when the tax setup of the company has such a tax. */
import { Input } from "@/components/ui";
import { CERT_MAX, NO_WHT, type HeldRow, type WhtState } from "@/lib/withholding";
import { formatCurrency } from "@/lib/utils";

export function WithheldFields({ vendor = false, state, rows, onChange }: { vendor?: boolean; state: WhtState; rows: HeldRow[]; onChange: (next: WhtState) => void }) {
  const put = (row: HeldRow, patch: { amount?: string; cert?: string; certDate?: string }) => {
    const old = state.rows[row.id] ?? { cert: "", certDate: "" };
    onChange({ ...state, rows: { ...state.rows, [row.id]: { ...old, ...patch } } });
  };
  const small = "mb-1 block text-xs font-medium text-muted";
  return (
    <div className="space-y-2" data-withheld={vendor ? "vendor" : "customer"}>
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input type="checkbox" className="h-5 w-5 shrink-0" checked={state.on} onChange={(e) => onChange(e.target.checked ? { ...state, on: true } : NO_WHT)} />
        {vendor ? "We keep tax back from this vendor" : "The customer kept tax back"}
      </label>
      {rows.map((r) => (
        <div key={r.id} className="grid grid-cols-2 items-end gap-3 sm:grid-cols-[10rem_minmax(0,1fr)_10rem]" data-withheld-row={r.id}>
          <label className="col-span-2 min-w-0 sm:col-span-1">
            <span className={small}>{r.name}{r.pct ? ` ${r.pct}%` : ""}</span>
            <Input type="number" min={0} step="any" aria-label={`${r.name} kept back`} value={r.text} onChange={(e) => put(r, { amount: e.target.value })} />
          </label>
          <label className="min-w-0"><span className={small}>Certificate no.</span><Input maxLength={CERT_MAX} aria-label={`Certificate of ${r.name}`} placeholder="Can be added later" value={r.cert} onChange={(e) => put(r, { cert: e.target.value })} /></label>
          <label className="min-w-0"><span className={small}>Certificate date</span><Input type="date" aria-label={`Certificate date of ${r.name}`} value={r.certDate} onChange={(e) => put(r, { certDate: e.target.value })} /></label>
          {r.typed && r.suggested > 0 && r.suggested !== r.amount ? (
            <button type="button" className="col-span-full justify-self-start text-xs font-medium text-primary hover:underline" onClick={() => put(r, { amount: undefined })}>Use {r.pct}%: {formatCurrency(r.suggested)}</button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
