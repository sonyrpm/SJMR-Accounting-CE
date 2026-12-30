/**
 * Professional (layout gst-professional): the clean modern India GST invoice. Every particular GST Rule 46 asks for
 * is always printed (supplier name, address, GSTIN; number and date; buyer and GSTIN; place of supply; reverse-charge
 * line; HSN / SAC; taxable value, rate and tax per line; signature). Optional: PAN, bank, UPI QR, tax summary, words.
 * Light type, one accent colour, whitespace instead of heavy boxes. India (GST) companies only; own file.
 */
import type { PrintDoc } from "@/lib/invoice-theme";
import type { Setting } from "@/lib/types";
import type { GstSheetItem, GstSheetModel } from "@/lib/gst-sheet-model";
import { formatDate } from "@/lib/utils";
import { MarkAmount, QrSvg, TaxSummary, BroughtRow, ContBar, ContSigns, SignStrip, shipToLines, shortTransportLabel } from "./gst-parts";

/** Column widths in millimetres (188 in all). */
export const PRO_COLS = { sn: 8, name: 46, hsn: 18, qty: 18, rate: 20, taxable: 24, gst: 14, tax: 20, total: 20 } as const;

function rateText(it: GstSheetItem): string {
  const seen = new Set<string>();
  let sum = 0;
  for (const p of it.taxParts || []) {
    if (seen.has(p.component)) continue;
    seen.add(p.component);
    sum += Number(p.rate || 0);
  }
  if (it.taxParts?.length) return `${Math.round(sum * 100) / 100}%`;
  return it.vatRate == null ? "" : `${it.vatRate}%`;
}

export function ProfessionalPage({
  model,
  settings,
  doc,
  mark,
  items,
  isLast,
  pageIndex,
  pageCount,
  broughtIn,
  carriedOut,
}: {
  model: GstSheetModel;
  settings: Setting;
  doc: PrintDoc;
  mark: string;
  items: GstSheetItem[];
  isLast: boolean;
  pageIndex: number;
  pageCount: number;
  broughtIn: number;
  carriedOut: number;
}) {
  // Fix 311: widened figure columns when "Widen number columns to fit big amounts" is on
  const cols = model.colsMm ?? Object.values(PRO_COLS);
  const v = model.v;
  const legal = String(settings.legal_name || "").trim();
  const idLine = [settings.vat_trn ? `GSTIN ${settings.vat_trn}` : "", model.companyPan ? `PAN ${model.companyPan}` : "", model.companyStateText ? `State ${model.companyStateText.replace(", Code : ", " (")})` : ""].filter(Boolean).join("   ·   ");
  const place = model.placeText || "";
  const hasX = Boolean(model.shipTo) || model.transport.length > 0;
  // the invoice details as label / value cells (short labels in the compact band)
  const cells: { label: string; value: string }[] = [
    { label: model.noLabel, value: doc.no },
    { label: "Date", value: `${formatDate(doc.date)}${model.timeText ? `  ${model.timeText}` : ""}` },
    { label: "Place of supply", value: place || "-" },
    { label: "Reverse charge", value: model.reverseCharge ? "Yes" : "No" },
    ...(v.doNo && doc.doNo ? [{ label: "D/O no", value: doc.doNo }] : []),
    ...(v.poNo && doc.poNo ? [{ label: "PO no", value: doc.poNo }] : []),
    ...(v.terms && doc.terms ? [{ label: model.kind === "credit-note" ? "Reason" : "Terms", value: doc.terms }] : []),
    ...model.transport.map((t) => ({ label: hasX ? shortTransportLabel(t.label) : t.label, value: t.value })),
    ...(doc.invoiceNo ? [{ label: "Against invoice", value: `${doc.invoiceNo}${doc.invoiceDate ? ` · ${formatDate(doc.invoiceDate)}` : ""}` }] : []),
  ];
  return (
    <div className="g-frame gp">
      <header className="gp-head">
        <div className="gp-brand">
          {v.logo && settings.logo_url ? <img src={settings.logo_url} alt="" className="gp-logo" /> : null}
          <div>
            {v.companyName ? <div className="gp-name">{settings.company_name}</div> : null}
            {legal && legal !== settings.company_name ? <div className="gp-line">{legal}</div> : null}
            {v.address && settings.address ? <div className="gp-line">{settings.address}</div> : null}
            {[v.phone ? settings.phone : "", v.email ? settings.email : "", model.websiteText].filter(Boolean).length ? <div className="gp-line">{[v.phone ? settings.phone : "", v.email ? settings.email : "", model.websiteText].filter(Boolean).join("   ·   ")}</div> : null}
            {idLine ? <div className="gp-line gp-id">{idLine}</div> : null}
          </div>
        </div>
        <div className="gp-title">
          {model.eInvoice?.qr ? <div className="gp-qr"><QrSvg text={model.eInvoice.qr} mm={22} /></div> : null}
          <div className="gp-title-text">
            <div className="gp-title-big">{model.title}</div>
            {model.copyLabel ? <div className="gp-copy">{model.copyLabel}</div> : null}
            {pageCount > 1 ? <div className="gp-copy">Page {pageIndex + 1} of {pageCount}</div> : null}
          </div>
        </div>
      </header>

      {model.eInvoice && (model.eInvoice.irn || model.eInvoice.ackNo || model.eInvoice.ackDate) ? (
        <div className="gp-irnline">
          {model.eInvoice.irn ? <span><i>IRN</i> <b className="gp-irn-no">{model.eInvoice.irn}</b></span> : null}
          {model.eInvoice.ackNo ? <span><i>Ack No.</i> <b>{model.eInvoice.ackNo}</b></span> : null}
          {model.eInvoice.ackDate ? <span><i>Ack Date</i> <b>{model.eInvoice.ackDate}</b></span> : null}
        </div>
      ) : null}
      {hasX ? (
        <div className="gp-info-x">
          <div className={`gp-cards${model.shipTo ? " gp-cards-2" : ""}`}>
            <div className="gp-card gp-card-tight">
              <div className="gp-lab">Bill to</div>
              <div className="gp-cust">{doc.customerName}</div>
              {doc.customerAddress ? <div className="gp-line">{doc.customerAddress}</div> : null}
              {doc.customerPhone ? <div className="gp-line">{doc.customerPhone}</div> : null}
              <div className="gp-line gp-id">GSTIN {doc.customerTrn || "Unregistered"}{model.buyerPan ? `   ·   PAN ${model.buyerPan}` : ""}</div>
            </div>
            {model.shipTo ? (
              <div className="gp-card gp-card-tight">
                <div className="gp-lab">Ship to</div>
                {shipToLines(model.shipTo).map((l, i) => <div key={i} className={i === 0 ? "gp-cust" : "gp-line"}>{l}</div>)}
              </div>
            ) : null}
          </div>
          <div className="gp-band">
            {cells.map((c) => <div key={c.label}><div className="gp-lab">{c.label}</div><div className="gp-val">{c.value}</div></div>)}
          </div>
        </div>
      ) : (
      <div className="gp-info">
        <div className="gp-card">
          <div className="gp-lab">Bill to</div>
          <div className="gp-cust">{doc.customerName}</div>
          {doc.customerAddress ? <div className="gp-line">{doc.customerAddress}</div> : null}
          {doc.customerPhone ? <div className="gp-line">{doc.customerPhone}</div> : null}
          <div className="gp-line gp-id">GSTIN {doc.customerTrn || "Unregistered"}{model.buyerPan ? `   ·   PAN ${model.buyerPan}` : ""}</div>
        </div>
        <div className="gp-card gp-grid">
          {cells.map((c) => <div key={c.label}><div className="gp-lab">{c.label}</div><div className="gp-val">{c.value}</div></div>)}
        </div>
      </div>
      )}

      <table className="gp-th g-fixed">
        <colgroup>{cols.map((w, i) => <col key={i} style={{ width: `${w}mm` }} />)}</colgroup>
        <thead>
          <tr>
            {v.col.sn === false ? null : <th>{v.label("sn", "#")}</th>}
            <th className="g-left">Description</th>
            <th>HSN / SAC</th>
            {v.col.qty === false ? null : <th className="g-right">{v.label("qty", "Qty")}</th>}
            {v.col.rate === false ? null : <th className="g-right">{v.label("rate", "Rate")}</th>}
            <th className="g-right">Taxable value</th>
            {v.col.gstPct === false ? null : <th>{v.label("gstPct", "GST %")}</th>}
            {v.col.gst === false ? null : <th className="g-right">{v.label("gst", "GST amount")}</th>}
            {v.col.total === false ? null : <th className="g-right">{v.label("total", "Total")}</th>}
          </tr>
        </thead>
      </table>

      <div className="g-items gp-items">
        <table className="g-fixed g-body gp-body" style={{ fontSize: `${model.fontPt}pt` }}>
          <colgroup>{cols.map((w, i) => <col key={i} style={{ width: `${w}mm` }} />)}</colgroup>
          <tbody>
            {model.carryForward && broughtIn > 0 ? <BroughtRow span={cols.length} model={model} amount={broughtIn} /> : null}
            {items.map((it) => (
              <tr key={it.sn}>
                {v.col.sn === false ? null : <td className="g-center gp-muted">{it.sn}</td>}
                <td className="g-left">
                  <div className="gp-desc">{it.display}</div>
                  {it.extra ? <div className="g-extra">{it.extra}</div> : null}
                </td>
                <td className="g-center">{it.hsnCode || ""}</td>
                {v.col.qty === false ? null : <td className="g-right">{`${it.quantity}${it.unit ? ` ${it.unit}` : ""}`}</td>}
                {v.col.rate === false ? null : <td className="g-right"><MarkAmount role="detail" text={model.fmt(it.unitPrice)} mark={mark} /></td>}
                <td className="g-right"><MarkAmount role="detail" text={model.fmt(it.taxable)} mark={mark} /></td>
                {v.col.gstPct === false ? null : <td className="g-center">{rateText(it)}</td>}
                {v.col.gst === false ? null : <td className="g-right"><MarkAmount role="detail" text={model.fmt(it.tax)} mark={mark} /></td>}
                {v.col.total === false ? null : <td className="g-right gp-strong"><MarkAmount role="detail" text={model.fmt(it.lineTotal)} mark={mark} /></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isLast ? (
        <>
          {model.showSummary ? <TaxSummary model={model} /> : null}
          <div className="gp-lower">
            <div className="gp-lower-l">
              {v.words ? (
                <div>
                  <div className="gp-lab">Amount in words</div>
                  <div className="gp-words">{model.currency} {model.words}</div>
                </div>
              ) : null}
              {model.notesText ? <div><div className="gp-lab">Notes</div><div className="gp-terms" style={{ whiteSpace: "pre-line" }}>{model.notesText}</div></div> : null}
              {model.bank.length || model.upiUri ? (
                <div className="gp-pay">
                  {model.bank.length ? (
                    <div className="gp-bank">
                      <div className="gp-lab">Bank details</div>
                      {model.bank.map((l) => <div key={l}>{l}</div>)}
                    </div>
                  ) : null}
                  {model.upiUri ? (
                    <div className="gp-upi">
                      <QrSvg text={model.upiUri} mm={22} />
                      <div className="g-upi-id">{model.upiId}</div>
                    </div>
                  ) : null}
                </div>
              ) : null}
              <div>
                <div className="gp-lab">Terms &amp; declaration</div>
                <div className="gp-terms">{model.declaration}</div>
              </div>
            </div>
            <div className="gp-lower-r">
              {model.discount > 0 ? <div className="gp-tot"><span>Total before discount</span><span><MarkAmount text={model.fmt(model.taxable + model.discount)} mark={mark} /></span></div> : null}
              {model.discount > 0 ? <div className="gp-tot"><span>Discount</span><span><MarkAmount text={model.fmt(model.discount)} mark={mark} /></span></div> : null}
              <div className="gp-tot"><span>Taxable value</span><span><MarkAmount text={model.fmt(model.taxable)} mark={mark} /></span></div>
              {model.taxRows.map((t) => (
                <div key={t.label} className="gp-tot"><span>{t.label}</span><span><MarkAmount text={model.fmt(t.amount)} mark={mark} /></span></div>
              ))}
              {model.beforeRound ? <div className="gp-tot"><span>{model.beforeRound.label}</span><span><MarkAmount text={model.fmt(model.beforeRound.amount)} mark={mark} /></span></div> : null}
              {Math.abs(model.roundOff) > 0.005 ? <div className="gp-tot"><span>Round off</span><span><MarkAmount text={model.fmt(model.roundOff)} mark={mark} /></span></div> : null}
              <table className="gp-grand">
                <tbody>
                  <tr>
                    <th className="g-left">Total</th>
                    <th className="g-right"><MarkAmount text={model.fmt(model.total)} mark={mark} /></th>
                  </tr>
                </tbody>
              </table>
              <div className="g-eoe">(E &amp; O.E.)</div>
            </div>
          </div>
          <SignStrip v={v} customer={false} />
          {v.signCustomer || v.signCompany ? (
            <div className="gp-signs">
              {v.signCustomer ? (
                <div className="gp-sign">
                  <div className="gp-sign-space" />
                  <div className="gp-sign-line" />
                  <div className="gp-sign-cap">{v.custSignText || "Customer signature"}</div>
                </div>
              ) : <div />}
              {v.signCompany ? (
                <div className="gp-sign">
                  <div className="gp-sign-space">
                    {settings.stamp_url && settings.show_stamp_on_pdf !== false ? <img src={settings.stamp_url} alt="" className="g-stamp" /> : null}
                    {settings.signature_url ? <img src={settings.signature_url} alt="" className="g-autograph" /> : null}
                  </div>
                  <div className="gp-sign-line" />
                  <div className="gp-sign-cap">{v.signText ? `${v.signText} · for ${settings.company_name}` : `Authorised signatory · for ${settings.company_name}`}</div>
                </div>
              ) : <div />}
            </div>
          ) : null}
        </>
      ) : (
        <>
          {model.sigOnCont ? <ContSigns model={model} settings={settings} /> : null}
          <ContBar model={model} className="gp-cont" pageIndex={pageIndex} pageCount={pageCount} carried={carriedOut} />
        </>
      )}
    </div>
  );
}
