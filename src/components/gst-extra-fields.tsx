import { useState } from "react";
import { Field, Input, Textarea } from "@/components/ui";
import { daysOverdueForEInvoice, emptyGstExtra, gstExtraProblem, hasGstExtra, normalizeGstExtra, type GstExtra, type GstExtraKey } from "@/lib/gst-extra";
import { localTodayISO } from "@/lib/utils";

/** Fix 357: ship-to, transport, e-way bill and e-invoice answer of an India GST tax invoice (inside "More details"). */
export function GstExtraFields({ value, onChange, invoiceDate, einvoice, readOnly, customer }: {
  /** The invoice's customer: the "Same as customer" button copies these into the ship-to boxes. */
  customer?: { name: string; gstin: string; state: string; address: string } | null;
  value?: GstExtra;
  onChange: (next: GstExtra) => void;
  invoiceDate: string;
  einvoice: boolean;
  readOnly?: boolean;
}) {
  const v = value || emptyGstExtra();
  const [open, setOpen] = useState(false);
  const set = (k: GstExtraKey, t: string) => onChange({ ...v, [k]: t });
  const problem = gstExtraProblem(normalizeGstExtra(v));
  const old = einvoice && !v.irn ? daysOverdueForEInvoice(invoiceDate, localTodayISO()) : 0;
  const filled = hasGstExtra(v);
  const box = (k: GstExtraKey, label: string, placeholder = "", type = "text") => (
    <Field label={label}>
      <Input type={type} value={v[k]} readOnly={readOnly} placeholder={placeholder} onChange={(e) => set(k, e.target.value)} />
    </Field>
  );
  return (
    <div className="col-span-full rounded-md border border-border p-2" data-gst-extra="">
      <button type="button" className="flex w-full items-center gap-2 text-left text-sm font-semibold text-primary" aria-expanded={open} onClick={() => setOpen((x) => !x)}>
        <span aria-hidden>{open ? "▾" : "▸"}</span> GST details: ship-to, transport, e-way bill, e-invoice
        {filled ? <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium">filled</span> : null}
      </button>
      {old > 0 ? (
        <p className="mt-1 text-xs text-amber-700" role="note">
          This invoice is {old} days old. The e-invoice portal accepts a document only within 30 days of its date (companies over the e-invoice turnover limit). Check the IRN before you send it.
        </p>
      ) : null}
      {open ? (
        <div className="mt-2 space-y-3">
          <div>
            <div className="mb-1 flex flex-wrap items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted">
              Ship to (consignee), when different from the customer
              {customer && !readOnly ? (
                <button type="button" className="rounded border border-border px-2 py-0.5 text-xs font-medium normal-case tracking-normal text-primary" onClick={() => onChange({ ...v, shipName: customer.name, shipGstin: customer.gstin, shipState: customer.state, shipAddress: customer.address })}>
                  Same as customer
                </button>
              ) : null}
            </div>
            <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(180px,1fr))]">
              {box("shipName", "Name")}
              {box("shipGstin", "GSTIN", "15 characters")}
              {box("shipState", "State")}
              <Field label="Address" className="col-span-full">
                <Textarea rows={2} value={v.shipAddress} readOnly={readOnly} onChange={(e) => set("shipAddress", e.target.value)} />
              </Field>
            </div>
          </div>
          <div>
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Transport and e-way bill</div>
            <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(160px,1fr))]">
              {box("dispatchDocNo", "Dispatch doc no.")}
              {box("dispatchedThrough", "Dispatched through")}
              {box("destination", "Destination")}
              {box("lrNo", "Bill of lading / LR-RR no.")}
              {box("vehicleNo", "Motor vehicle no.")}
              {box("deliveryTerms", "Terms of delivery")}
              {box("deliveryNoteDate", "Delivery note date", "", "date")}
              {box("eWayNo", "e-Way bill no.", "12 digits")}
              {box("eWayDate", "e-Way bill date", "", "date")}
            </div>
          </div>
          <div>
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">E-invoice answer from the portal (paste it here to print it)</div>
            <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(180px,1fr))]">
              {box("irn", "IRN", "64 characters")}
              {box("ackNo", "Ack no.")}
              {box("ackDate", "Ack date", "", "date")}
              <Field label="Signed QR text" className="col-span-full">
                <Textarea rows={2} value={v.signedQr} readOnly={readOnly} onChange={(e) => set("signedQr", e.target.value)} placeholder="The long QR text from the portal answer" />
              </Field>
            </div>
            <p className="mt-1 text-xs text-muted">SJMR cannot sign the QR itself; only the portal can. Paste the text it returned and the invoice prints it as a QR.</p>
          </div>
          {problem ? <p className="text-xs text-danger" role="alert">{problem}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
