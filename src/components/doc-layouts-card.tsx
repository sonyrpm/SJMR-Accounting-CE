// Fix 441: Invoice Design > Layout: a separate design per document type, and the preview with a real invoice.
// Two switches, both off by default. Off = every document prints with the tax invoice's design (as before) and the preview
// shows the sample invoice.
import { useState } from "react";
import { Button, Card, Input, Select } from "@/components/ui";
import { DOC_LAYOUT_KINDS, type DocLayoutKind, type DocLayouts } from "@/lib/doc-layouts";
import type { InvoiceLayout } from "@/lib/invoice-theme";

function Switch({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint: string; disabled?: boolean }) {
  return (
    <label className={`flex items-start gap-2 text-sm ${disabled ? "opacity-60" : ""}`}>
      <input type="checkbox" role="switch" className="mt-0.5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="font-medium">{label}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
    </label>
  );
}

export function DocLayoutsCard({
  value,
  layouts,
  invoiceLayoutLabel,
  canEdit,
  onChange,
  realOn,
  onRealOn,
  realBusy,
  realNote,
  onLoadReal,
}: {
  value: DocLayouts;
  layouts: { id: InvoiceLayout; label: string }[];
  invoiceLayoutLabel: string;
  canEdit: boolean;
  onChange: (next: DocLayouts) => void;
  realOn: boolean;
  onRealOn: (on: boolean) => void;
  realBusy: boolean;
  realNote: string;
  onLoadReal: (invoiceNo: string) => void;
}) {
  const [no, setNo] = useState("");
  return (
    <Card className="space-y-3" data-doc-layouts>
      <h2 className="font-semibold">Designs per document and real preview</h2>

      <div className="space-y-2">
        <Switch
          checked={value.on}
          disabled={!canEdit}
          onChange={(v) => onChange({ ...value, on: v })}
          label="Separate design per document type"
          hint={`Off = every document prints with the tax invoice design (${invoiceLayoutLabel}). Saved for the company at once.`}
        />
        {value.on ? (
          <div className="grid gap-2 sm:grid-cols-2">
            {DOC_LAYOUT_KINDS.map((k) => (
              <label key={k.id} className="grid gap-1 text-xs">
                <span className="text-muted">{k.label}</span>
                <Select
                  value={value.map[k.id] || ""}
                  disabled={!canEdit}
                  aria-label={`Design for ${k.label}`}
                  onChange={(e) => {
                    const map = { ...value.map };
                    if (e.target.value) map[k.id as DocLayoutKind] = e.target.value as InvoiceLayout;
                    else delete map[k.id as DocLayoutKind];
                    onChange({ ...value, map });
                  }}
                >
                  <option value="">Same as the tax invoice</option>
                  {layouts.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.label}
                    </option>
                  ))}
                </Select>
              </label>
            ))}
            <p className="text-xs text-muted sm:col-span-2">
              A document prints with that layout's own saved settings (fonts, columns, signatures...). To set them up, choose the layout above, change it and press Save design, then choose the tax invoice layout again.
            </p>
          </div>
        ) : null}
      </div>

      <div className="space-y-2 border-t border-border pt-2">
        <Switch checked={realOn} onChange={onRealOn} label="Preview with a real invoice" hint="Shows one of your saved tax invoices in the preview instead of the sample. Nothing is changed or saved." />
        {realOn ? (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (no.trim()) onLoadReal(no.trim());
            }}
          >
            <Input value={no} maxLength={60} placeholder="Invoice number, e.g. 2026/0108" aria-label="Invoice number for the preview" onChange={(e) => setNo(e.target.value)} />
            <Button type="submit" variant="secondary" disabled={realBusy || !no.trim()}>
              Show
            </Button>
          </form>
        ) : null}
        {realOn && realNote ? <p className="text-xs text-muted">{realNote}</p> : null}
      </div>
    </Card>
  );
}
