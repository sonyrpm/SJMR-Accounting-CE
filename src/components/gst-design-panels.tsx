import type { ReactNode } from "react";
import { Card, Field, Input } from "@/components/ui";
import { GST_COL_LABELS, GST_LAYOUT_COLS, parseGstView, resolveGstView, type GstColKey, type GstView } from "@/lib/gst-view";
import type { InvoicePrintOpts } from "@/lib/invoice-theme";

/**
 * Fix 359: the Invoice Design options of the India GST layouts. Only options that suit a GST invoice are offered (see `gst-view.ts`);
 * the UAE controls that do nothing for these layouts are not shown. Each panel edits `opts.gstView` of the layout being designed.
 */
type Props = { layout: string; opts: InvoicePrintOpts; onView: (next: GstView) => void };

function Tick({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <label className="check-row" style={disabled ? { opacity: 0.65 } : undefined}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => { if (!disabled) onChange(e.target.checked); }} />
      <span className="grow-field">{children}</span>
    </label>
  );
}

const view = (opts: InvoicePrintOpts): GstView => parseGstView(opts.gstView);
type BoolKey = "logo" | "companyName" | "address" | "phone" | "email" | "website" | "time" | "doNo" | "poNo" | "terms" | "notes" | "words" | "bank" | "received" | "delivered" | "signCompany" | "signCustomer";

/** Header tab: what the company block and the invoice details print. */
export function GstHeaderCard({ layout, opts, onView, companyName, website }: Props & { companyName?: string; website?: string }) {
  const v = view(opts);
  const r = resolveGstView(layout, v, opts.gstHideQtyRate === true);
  const set = (k: BoolKey, on: boolean) => onView({ ...v, [k]: on });
  return (
    <Card className="space-y-2" data-gst-panel="header">
      <h2 className="font-semibold">Print content / visibility (GST layouts)</h2>
      <p className="text-xs text-muted">These ticks only choose what prints. Change the values in Company profile.</p>
      <p className="pt-1 text-xs font-semibold uppercase tracking-wide text-muted">Company block</p>
      <Tick checked={r.companyName} onChange={(x) => set("companyName", x)}>Company{companyName ? ` · ${companyName}` : ""}</Tick>
      <Tick checked={r.logo} onChange={(x) => set("logo", x)}>Company logo</Tick>
      <Tick checked={r.address} onChange={(x) => set("address", x)}>Address</Tick>
      <Tick checked={r.phone} onChange={(x) => set("phone", x)}>Phone</Tick>
      <Tick checked={r.email} onChange={(x) => set("email", x)}>Email</Tick>
      <Tick checked={r.website} onChange={(x) => set("website", x)}>Website{website ? ` · ${website}` : ""}</Tick>
      <Tick checked disabled onChange={() => undefined}>GSTIN <span className="ms-1 text-[11px] text-muted">(always printed: a GST invoice must show it)</span></Tick>
      <p className="pt-2 text-xs font-semibold uppercase tracking-wide text-muted">Invoice details</p>
      <Tick checked disabled onChange={() => undefined}>Place of supply <span className="ms-1 text-[11px] text-muted">(always printed)</span></Tick>
      <Tick checked={r.doNo} onChange={(x) => set("doNo", x)}>D/O No <span className="ms-1 text-[11px] text-muted">(only when the invoice has one)</span></Tick>
      <Tick checked={r.poNo} onChange={(x) => set("poNo", x)}>PO No</Tick>
      <Tick checked={r.terms} onChange={(x) => set("terms", x)}>Payment terms</Tick>
      <Tick checked={r.time} onChange={(x) => set("time", x)}>Time <span className="ms-1 text-[11px] text-muted">(time the invoice was first saved)</span></Tick>
    </Card>
  );
}

/** Item table tab: which columns print and what they are called. HSN / SAC, description and the taxable amount are always printed. */
export function GstTableCard({ layout, opts, onView, onHideQtyRate }: Props & { onHideQtyRate: (on: boolean) => void }) {
  const v = view(opts);
  const keys: readonly GstColKey[] = GST_LAYOUT_COLS[layout] || [];
  const r = resolveGstView(layout, v, opts.gstHideQtyRate === true);
  const setCol = (k: GstColKey, on: boolean) => onView({ ...v, cols: { ...(v.cols || {}), [k]: on } });
  const setLabel = (k: GstColKey, t: string) => {
    const labels = { ...(v.labels || {}) };
    if (t.trim()) labels[k] = t; else delete labels[k];
    onView({ ...v, labels });
  };
  return (
    <div className="space-y-3 rounded-md border border-border p-3" data-gst-panel="table">
      <h3 className="text-sm font-semibold">Item table columns (GST layout)</h3>
      <p className="text-xs text-muted">Sr. No., Description, HSN / SAC and amount always print.</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {keys.map((k) => (
          <div key={k} className="space-y-1">
            <Tick checked={r.col[k] !== false} onChange={(x) => setCol(k, x)}>{GST_COL_LABELS[k]}</Tick>
            <Input value={v.labels?.[k] || ""} maxLength={24} placeholder="Heading (empty = standard)" aria-label={`${GST_COL_LABELS[k]} heading`} onChange={(e) => setLabel(k, e.target.value)} />
          </div>
        ))}
      </div>
      {keys.includes("qty") && keys.includes("rate") ? (
        <Tick checked={opts.gstHideQtyRate === true} onChange={onHideQtyRate}>
          Leave out Quantity and Rate{keys.includes("unit") ? " and per" : ""}
          <span className="ms-1 text-[11px] text-muted">(service invoices with SAC and amount only)</span>
        </Tick>
      ) : null}
    </div>
  );
}

/** Totals tab: words, notes and the font of the totals. The tax rows and the taxable value are fixed by the GST format. */
export function GstTotalsCard({ layout, opts, onView, discountOn, onDiscount }: Props & { discountOn: boolean; onDiscount?: (on: boolean) => void }) {
  const v = view(opts);
  const r = resolveGstView(layout, v, opts.gstHideQtyRate === true);
  return (
    <Card className="space-y-2" data-gst-panel="totals">
      <h2 className="font-semibold">Words, notes and totals font (GST layouts)</h2>
      <p className="text-xs text-muted">Taxable value, tax rows and total are fixed by the GST format.</p>
      {/* Fix 682: without onDiscount the discount is shown read-only (its home is Settings > Tax). */}
      {onDiscount ? <Tick checked={discountOn} onChange={onDiscount}>Discount <span className="ms-1 text-[11px] text-muted">(same as Sales Discount Enable · all layouts)</span></Tick> : <p className="text-sm">Discount: <span className="font-medium">{discountOn ? "On" : "Off"}</span> <span className="ms-1 text-[11px] text-muted">(edit in Settings › Tax)</span></p>}
      <Tick checked={r.words} onChange={(x) => onView({ ...v, words: x })}>Amount in words</Tick>
      <Tick checked={r.bank} onChange={(x) => onView({ ...v, bank: x })}>Bank details <span className="ms-1 text-[11px] text-muted">(from Settings; the UPI QR is set in the GST invoice card)</span></Tick>
      <Tick checked={r.notes} onChange={(x) => onView({ ...v, notes: x })}>Notes <span className="ms-1 text-[11px] text-muted">(the invoice&apos;s own notes, under the items)</span></Tick>
      <div className="grid grid-cols-2 gap-2 pt-1">
        <Field label="Totals font (pt, empty = the layout's own)">
          <Input
            type="number" min={6} max={14} step={0.5}
            value={v.totalsPt ? String(v.totalsPt) : ""}
            onChange={(e) => { const n = Number(e.target.value); const next = { ...v }; if (Number.isFinite(n) && n >= 6 && n <= 14) next.totalsPt = n; else delete next.totalsPt; onView(next); }}
          />
        </Field>
      </div>
    </Card>
  );
}

/** Signatures tab: company and customer signature boxes, Received by / Delivered by. */
export function GstSignCard({ layout, opts, onView }: Props) {
  const v = view(opts);
  const r = resolveGstView(layout, v, opts.gstHideQtyRate === true);
  return (
    <Card className="space-y-2" data-gst-panel="sign">
      <h2 className="font-semibold">Signature boxes (GST layouts)</h2>
      <Tick checked={r.signCompany} onChange={(x) => onView({ ...v, signCompany: x })}>Authorised signatory</Tick>
      {r.signCompany ? (
        <Field label="Authorised signatory label">
          <Input value={v.signText || ""} maxLength={60} placeholder="Authorised Signatory" onChange={(e) => onView({ ...v, signText: e.target.value })} />
        </Field>
      ) : null}
      <Tick checked={r.signCustomer} onChange={(x) => onView({ ...v, signCustomer: x })}>Customer signature</Tick>
      {r.signCustomer ? (
        <Field label="Customer signature label">
          <Input value={v.custSignText || ""} maxLength={60} placeholder="Customer Signature" onChange={(e) => onView({ ...v, custSignText: e.target.value })} />
        </Field>
      ) : null}
      <Tick checked={r.received} onChange={(x) => onView({ ...v, received: x })}>Received by</Tick>
      <Tick checked={r.delivered} onChange={(x) => onView({ ...v, delivered: x })}>Delivered by</Tick>
      <p className="text-[11px] text-muted">Stamp and signature images: card below.</p>
    </Card>
  );
}
