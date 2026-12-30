/** Small shared pieces of the India GST invoice sheets. */
import QRCode from "qrcode";
import { Fragment, type ReactNode } from "react";
import type { GstSheetModel } from "@/lib/gst-sheet-model";
import type { Setting } from "@/lib/types";
import { CurrencyMark } from "@/components/currency-mark";
import { currencyDisplay, symbolVisible, type MoneyRole } from "@/lib/currency-display";

/** A QR code drawn as one SVG path (square modules, white quiet zone). Returns nothing when the text cannot be encoded. */
export function QrSvg({ text, mm }: { text: string; mm: number }) {
  let size: number;
  let path = "";
  try {
    const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
    size = qr.modules.size;
    for (let r = 0; r < size; r += 1) for (let c = 0; c < size; c += 1) if (qr.modules.get(r, c)) path += `M${c} ${r}h1v1h-1z`;
  } catch {
    return null;
  }
  const pad = 2;
  return (
    <svg className="g-qr" width={`${mm}mm`} height={`${mm}mm`} viewBox={`${-pad} ${-pad} ${size + pad * 2} ${size + pad * 2}`} shapeRendering="crispEdges" role="img" aria-label="UPI QR">
      <rect x={-pad} y={-pad} width={size + pad * 2} height={size + pad * 2} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/** An amount with the currency mark in front (the mark is an image, so every PC prints it).
 * Fix 314: follows Settings > Currency (show symbols, totals only, size) like the UAE layouts. */
export function MarkAmount({ text, mark, role = "total" }: { text: string; mark: string; role?: MoneyRole }) {
  const display = currencyDisplay();
  if (!mark || !symbolVisible(role, display)) return <>{text}</>;
  return (
    <span className="g-mark-amt">
      <CurrencyMark mark={mark} imageClass="g-mark" textClass="g-mark-text" scale={display.scalePct / 100} />
      {text}
    </span>
  );
}

export function Row({ label, children, strong }: { label: string; children: ReactNode; strong?: boolean }) {
  return (
    <div className={`g-kv${strong ? " g-strong" : ""}`}>
      <span className="g-k">{label}</span>
      <span className="g-c">:</span>
      <span className="g-v">{children}</span>
    </div>
  );
}

/** Tax summary by HSN / SAC and rate: taxable value, then rate and amount of each component, then total tax. */
export function TaxSummary({ model }: { model: GstSheetModel }) {
  const comps = model.summaryComponents;
  const sum = (pick: (r: GstSheetModel["summary"][number]) => number) => model.summary.reduce((s, r) => s + pick(r), 0);
  return (
    <table className="g-summary">
      <thead>
        <tr>
          <th rowSpan={2} className="g-left">HSN / SAC</th>
          <th rowSpan={2} className="g-right">Taxable Value</th>
          {comps.map((c) => <th key={c} colSpan={2}>{c}</th>)}
          <th rowSpan={2} className="g-right">Total Tax</th>
        </tr>
        <tr>
          {comps.map((c) => (
            <Fragment key={c}>
              <th>Rate</th>
              <th className="g-right">Amount</th>
            </Fragment>
          ))}
        </tr>
      </thead>
      <tbody>
        {model.summary.map((r, i) => (
          <tr key={`${r.hsn}-${r.ratePct}-${i}`}>
            <td className="g-left">{r.hsn || "-"}</td>
            <td className="g-right">{model.fmt(r.taxable)}</td>
            {comps.map((c) => {
              const part = r.parts.find((p) => p.component === c);
              return (
                <Fragment key={c}>
                  <td className="g-center">{part ? `${part.rate}%` : "-"}</td>
                  <td className="g-right">{part ? model.fmt(part.amount) : "-"}</td>
                </Fragment>
              );
            })}
            <td className="g-right">{model.fmt(r.totalTax)}</td>
          </tr>
        ))}
        <tr className="g-bold">
          <td className="g-left">Total</td>
          <td className="g-right">{model.fmt(sum((r) => r.taxable))}</td>
          {comps.map((c) => (
            <Fragment key={c}>
              <td />
              <td className="g-right">{model.fmt(sum((r) => r.parts.find((p) => p.component === c)?.amount || 0))}</td>
            </Fragment>
          ))}
          <td className="g-right">{model.fmt(sum((r) => r.totalTax))}</td>
        </tr>
      </tbody>
    </table>
  );
}

/** "Continued on next page" bar at the foot of a page that is not the last. A bordered row in the layout's own line weight (Fix 104). */
export function ContBar({ model, className = "", pageIndex, pageCount, carried }: { model: GstSheetModel; className?: string; pageIndex: number; pageCount: number; carried: number }) {
  return (
    <div className={`g-cont ${className}`.trim()}>
      <span>Continued on next page ... ({pageIndex + 1} / {pageCount})</span>
      {model.carryForward && carried > 0 ? <b className="g-cf">Carried forward&nbsp;&nbsp;{model.fmt(carried)}</b> : null}
    </div>
  );
}

/** "Brought forward" row at the top of an item table (Fix 104, option "Carried forward"). */
export function BroughtRow({ span, model, amount }: { span: number; model: GstSheetModel; amount: number }) {
  return (
    <tr className="g-bf">
      <td colSpan={span}>
        <span>Brought forward</span>
        <b>{model.fmt(amount)}</b>
      </td>
    </tr>
  );
}

/** Signature strip on a page that is not the last: only when the layout's option "Signature boxes on the last page only" is off. The stamp follows its own option. */
export function ContSigns({ model, settings }: { model: GstSheetModel; settings: Setting }) {
  return (
    <div className="g-csigns">
      <div className="g-csign">
        <div className="g-csign-space" />
        <div className="g-csign-line" />
        <div className="g-csign-cap">Customer signature</div>
      </div>
      <div className="g-csign">
        <div className="g-csign-space">
          {model.stampOnCont && settings.stamp_url && settings.show_stamp_on_pdf !== false ? <img src={settings.stamp_url} alt="" className="g-stamp" /> : null}
        </div>
        <div className="g-csign-line" />
        <div className="g-csign-cap">Authorised signatory · for {settings.company_name}</div>
      </div>
    </div>
  );
}

/** Fix 359: the Received by / Delivered by boxes (and, where the layout has no box of its own, the customer signature) in one row under the totals. */
export function SignStrip({ v, customer }: { v: { received: boolean; delivered: boolean; custSignText: string }; customer: boolean }) {
  if (!v.received && !v.delivered && !customer) return null;
  return (
    <div className="g-strip">
      {v.received ? <div className="g-strip-box"><div className="g-strip-line" /><div className="g-strip-cap">Received by</div></div> : null}
      {v.delivered ? <div className="g-strip-box"><div className="g-strip-line" /><div className="g-strip-cap">Delivered by</div></div> : null}
      {customer ? <div className="g-strip-box"><div className="g-strip-line" /><div className="g-strip-cap">{v.custSignText || "Customer Signature"}</div></div> : null}
    </div>
  );
}

/** Fix 361: the e-invoice answer of the portal (IRN, Ack no / date, signed QR) as one strip, the same on every GST layout. */
export function EInvoiceStrip({ eInvoice }: { eInvoice: { irn: string; ackNo: string; ackDate: string; qr: string } | null }) {
  if (!eInvoice) return null;
  return (
    <div className="g-irn">
      <div className="g-irn-text">
        {eInvoice.irn ? <div><span>IRN</span> <b className="g-irn-no">{eInvoice.irn}</b></div> : null}
        {eInvoice.ackNo ? <div><span>Ack No.</span> <b>{eInvoice.ackNo}</b></div> : null}
        {eInvoice.ackDate ? <div><span>Ack Date</span> <b>{eInvoice.ackDate}</b></div> : null}
      </div>
      {eInvoice.qr ? <QrSvg text={eInvoice.qr} mm={22} /> : null}
    </div>
  );
}

/** Fix 361: ship-to (consignee) lines for the layouts that print the buyer as a list. */
export function shipToLines(shipTo: { name: string; address: string; gstin: string; state: string } | null): string[] {
  if (!shipTo) return [];
  return [shipTo.name, ...String(shipTo.address || "").split(/\n+/), shipTo.gstin ? `GSTIN ${shipTo.gstin}` : "", shipTo.state ? shipTo.state : ""].map((x) => x.trim()).filter(Boolean);
}

/** Fix 362: short labels for the compact details band. */
const SHORT_TRANSPORT: Record<string, string> = {
  "Dispatch Doc No.": "Dispatch doc", "Dispatched through": "Through", "Bill of Lading/LR-RR No.": "LR / RR no", "Motor Vehicle No.": "Vehicle no",
  "Terms of Delivery": "Delivery terms", "Delivery Note Date": "DN date", "e-Way Bill No.": "e-Way bill", "e-Way Bill Date": "e-Way date", "Destination": "Destination",
};
export const shortTransportLabel = (label: string): string => SHORT_TRANSPORT[label] || label;
