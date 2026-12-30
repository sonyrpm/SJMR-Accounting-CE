// Fix 439: Invoice Design > Page & colour: fonts, footer line, margins / letterhead paper. Three switches, all off by default.
import { Card, Input, Select } from "@/components/ui";
import { FOOTER_TEXT_MAX, MARGIN_LIMITS, PRINT_FONTS, type PageExtras, type PrintFontId } from "@/lib/page-extras";

function Switch({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint: string }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" role="switch" className="mt-0.5" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
    </label>
  );
}

function FontPick({ label, value, onChange }: { label: string; value: PrintFontId; onChange: (v: PrintFontId) => void }) {
  return (
    <label className="grid gap-1 text-xs">
      <span className="text-muted">{label}</span>
      <Select value={value} onChange={(e) => onChange(e.target.value as PrintFontId)} aria-label={label}>
        {PRINT_FONTS.map((f) => (
          <option key={f.id || "own"} value={f.id} style={f.css ? { fontFamily: f.css } : undefined}>
            {f.label}
          </option>
        ))}
      </Select>
    </label>
  );
}

function MmBox({ label, value, max, onChange }: { label: string; value: number; max: number; onChange: (v: number) => void }) {
  return (
    <label className="grid gap-1 text-xs">
      <span className="text-muted">{label}</span>
      <Input
        type="number"
        min={0}
        max={max}
        step={0.5}
        value={value || ""}
        placeholder="0"
        aria-label={label}
        onChange={(e) => {
          const n = Number(e.target.value);
          onChange(Number.isFinite(n) && n > 0 ? Math.min(max, Math.round(n * 2) / 2) : 0);
        }}
      />
    </label>
  );
}

export function PageExtrasCard({ value, onChange }: { value: PageExtras; onChange: (next: PageExtras) => void }) {
  const set = <K extends keyof PageExtras>(key: K, v: PageExtras[K]) => onChange({ ...value, [key]: v });
  return (
    <Card className="space-y-3" data-page-extras>
      <h2 className="font-semibold">Fonts, footer and margins</h2>
      <p className="text-xs text-muted">Each part has its own switch and works on every layout of this company. Off = the page prints as before.</p>

      <div className="space-y-2 border-t border-border pt-2">
        <Switch checked={value.fonts} onChange={(v) => set("fonts", v)} label="Own fonts" hint="Font for headings, body text and figures. Arabic text keeps its own font." />
        {value.fonts ? (
          <div className="grid gap-2 sm:grid-cols-3">
            <FontPick label="Headings" value={value.fontHead} onChange={(v) => set("fontHead", v)} />
            <FontPick label="Body text" value={value.fontBody} onChange={(v) => set("fontBody", v)} />
            <FontPick label="Figures" value={value.fontNum} onChange={(v) => set("fontNum", v)} />
          </div>
        ) : null}
      </div>

      <div className="space-y-2 border-t border-border pt-2">
        <Switch checked={value.footer} onChange={(v) => set("footer", v)} label="Footer line" hint="One small line at the bottom of every page." />
        {value.footer ? (
          <div className="grid gap-2">
            <label className="grid gap-1 text-xs">
              <span className="text-muted">Footer text (optional)</span>
              <Input value={value.footerText} maxLength={FOOTER_TEXT_MAX} placeholder="e.g. Thank you for your business · www.example.com" aria-label="Footer text" onChange={(e) => set("footerText", e.target.value)} />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={value.pageNo} onChange={(e) => set("pageNo", e.target.checked)} />
              Page number (Page 1 of 2)
            </label>
          </div>
        ) : null}
      </div>

      <div className="space-y-2 border-t border-border pt-2">
        <Switch checked={value.margins} onChange={(v) => set("margins", v)} label="Margins and letterhead paper" hint="Extra blank space around the page. Fewer item rows fit on a page." />
        {value.margins ? (
          <div className="grid gap-2">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <MmBox label="Top (mm)" value={value.topMm} max={MARGIN_LIMITS.top} onChange={(v) => set("topMm", v)} />
              <MmBox label="Bottom (mm)" value={value.bottomMm} max={MARGIN_LIMITS.bottom} onChange={(v) => set("bottomMm", v)} />
              <MmBox label="Left (mm)" value={value.leftMm} max={MARGIN_LIMITS.side} onChange={(v) => set("leftMm", v)} />
              <MmBox label="Right (mm)" value={value.rightMm} max={MARGIN_LIMITS.side} onChange={(v) => set("rightMm", v)} />
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={value.letterhead} onChange={(e) => set("letterhead", e.target.checked)} />
              <span>
                Printing on letterhead paper
                <span className="block text-xs text-muted">The logo and the company name and address do not print, so the printed heading of the paper shows there. Set Top (mm) to the height of that printed heading (measure it with a ruler, often 30 to 45 mm).</span>
                {value.letterhead && !value.topMm ? <span className="mt-1 block text-xs font-medium text-amber-700" data-letterhead-top-hint>Top is 0 mm: the title will print on top of the paper's heading.</span> : null}
              </span>
            </label>
          </div>
        ) : null}
      </div>
    </Card>
  );
}
