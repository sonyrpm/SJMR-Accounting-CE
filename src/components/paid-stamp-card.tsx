// Fix 673: Invoice Design > Totals: the PAID stamp (replaces the received stamp). Saved per layout like the other design options.
import { Button, Card, Input, Select } from "@/components/ui";
import { PAID_LIMITS, PAID_PLACES, type PaidPlace, type PaidStampOpts } from "@/lib/paid-stamp";

function Switch({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className="flex items-start gap-2 text-sm" style={disabled ? { opacity: 0.6 } : undefined}>
      <input type="checkbox" role="switch" className="mt-0.5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-medium">{label}</span>
        {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
      </span>
    </label>
  );
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function PaidStampCard({ value, shown, arabicLayout, onChange }: { value: PaidStampOpts; shown: boolean; arabicLayout: boolean; onChange: (next: PaidStampOpts) => void }) {
  const set = <K extends keyof PaidStampOpts>(key: K, v: PaidStampOpts[K]) => onChange({ ...value, [key]: v });
  const size = (n: number) => set("sizePct", Math.min(PAID_LIMITS.sizeMax, Math.max(PAID_LIMITS.sizeMin, Math.round(n))));
  const nudge = (axis: "xMm" | "yMm", sign: number, e: { shiftKey: boolean }) => {
    const step = e.shiftKey ? 0.1 : 0.5;
    set(axis, Math.min(PAID_LIMITS.moveMm, Math.max(-PAID_LIMITS.moveMm, round1(value[axis] + sign * step))));
  };
  const arrow = "h-9 w-9 px-0";
  return (
    <Card className="space-y-3" data-paid-stamp-card>
      <h2 className="font-semibold">Paid stamp</h2>
      <Switch checked={shown} onChange={(v) => set("on", v)} label="Show paid stamp" hint="Saved, fully paid sales invoices. The date is the date of the receipt that paid the invoice. Off for new companies." />
      <div className="space-y-3 border-t border-border pt-3" style={shown ? undefined : { opacity: 0.55 }} aria-disabled={!shown}>
        <Switch checked={value.uneven} onChange={(v) => set("uneven", v)} label="Uneven ink" hint="Fine grain and light patches like a real stamp. The shape stays straight. Off = solid ink." disabled={!shown} />
        <label className="grid gap-1 text-xs">
          <span className="text-muted">Place (always inside the item table)</span>
          <Select value={value.place} disabled={!shown} onChange={(e) => set("place", e.target.value as PaidPlace)} aria-label="Paid stamp place">
            {PAID_PLACES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </Select>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid gap-1 text-xs">
            <span className="text-muted">Move (0.5 mm, Shift 0.1 mm)</span>
            <div className="grid w-fit grid-cols-3 gap-1">
              <span />
              <Button type="button" variant="secondary" className={arrow} disabled={!shown} aria-label="Move paid stamp up" onClick={(e) => nudge("yMm", -1, e)}>↑</Button>
              <span />
              <Button type="button" variant="secondary" className={arrow} disabled={!shown} aria-label="Move paid stamp left" onClick={(e) => nudge("xMm", -1, e)}>←</Button>
              <Button type="button" variant="ghost" className="h-9 px-1 text-[10px]" disabled={!shown} aria-label="Centre the paid stamp" onClick={() => onChange({ ...value, xMm: 0, yMm: 0 })}>centre</Button>
              <Button type="button" variant="secondary" className={arrow} disabled={!shown} aria-label="Move paid stamp right" onClick={(e) => nudge("xMm", 1, e)}>→</Button>
              <span />
              <Button type="button" variant="secondary" className={arrow} disabled={!shown} aria-label="Move paid stamp down" onClick={(e) => nudge("yMm", 1, e)}>↓</Button>
              <span />
            </div>
          </div>
          <div className="grid content-start gap-2 text-xs">
            <span className="text-muted">Size</span>
            <div className="flex items-center gap-1">
              <Button type="button" variant="secondary" className="h-9 w-9 px-0" disabled={!shown} aria-label="Make the paid stamp smaller" onClick={(e) => size(value.sizePct - (e.shiftKey ? 1 : PAID_LIMITS.sizeStep))}>−</Button>
              <Input type="number" className="text-center" min={PAID_LIMITS.sizeMin} max={PAID_LIMITS.sizeMax} step={PAID_LIMITS.sizeStep} value={value.sizePct} disabled={!shown} aria-label="Paid stamp size in percent" onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n) && n > 0) size(n); }} />
              <span className="text-muted">%</span>
              <Button type="button" variant="secondary" className="h-9 w-9 px-0" disabled={!shown} aria-label="Make the paid stamp bigger" onClick={(e) => size(value.sizePct + (e.shiftKey ? 1 : PAID_LIMITS.sizeStep))}>+</Button>
            </div>
            <input type="range" min={PAID_LIMITS.sizeMin} max={PAID_LIMITS.sizeMax} step={PAID_LIMITS.sizeStep} value={value.sizePct} disabled={!shown} aria-label="Paid stamp size slider" onChange={(e) => size(Number(e.target.value))} />
          </div>
        </div>
        <label className="grid gap-1 text-xs">
          <span className="text-muted">Tilt {value.tiltDeg}°</span>
          <input type="range" min={PAID_LIMITS.tiltMin} max={PAID_LIMITS.tiltMax} step={1} value={value.tiltDeg} disabled={!shown} aria-label="Paid stamp tilt" onChange={(e) => set("tiltDeg", Number(e.target.value))} />
        </label>
        <label className="grid gap-1 text-xs">
          <span className="text-muted">Strength {value.strengthPct} %</span>
          <input type="range" min={PAID_LIMITS.strengthMin} max={PAID_LIMITS.strengthMax} step={1} value={value.strengthPct} disabled={!shown} aria-label="Paid stamp strength" onChange={(e) => set("strengthPct", Number(e.target.value))} />
        </label>
        <Switch checked={value.date} onChange={(v) => set("date", v)} label="Show the date" hint="Date of the receipt that paid the invoice (the invoice date when it was paid at the sale)." disabled={!shown} />
        <Switch checked={value.arabic} onChange={(v) => set("arabic", v)} label="Arabic word under PAID" hint={arabicLayout ? "Printed with the Arabic word for paid." : "Only when this layout prints Arabic."} disabled={!shown || !arabicLayout} />
      </div>
    </Card>
  );
}
