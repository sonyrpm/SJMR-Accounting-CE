/**
 * GST Tax Invoice (layout gst-sample1): letterhead, PAN / TAX INVOICE / copy bar, buyer and invoice boxes,
 * a full-height item table, words, tax summary (when the bill has several rates), totals block, UPI QR,
 * signatures and bank line. Drawn only for India (GST) companies. Own file: the other layouts are not touched.
 */
import { columnLines } from "@/lib/gst-fit";
import type { PrintDoc } from "@/lib/invoice-theme";
import type { Setting } from "@/lib/types";
import type { GstSheetItem, GstSheetModel } from "@/lib/gst-sheet-model";
import { formatDate } from "@/lib/utils";
import { MarkAmount, QrSvg, Row, TaxSummary, BroughtRow, ContBar, ContSigns, SignStrip, EInvoiceStrip, shipToLines } from "./gst-parts";

/** Column widths in millimetres; they add up to the 188 mm inside the page margins. */
export const S1_COLS = { sn: 12, name: 74, hsn: 22, qty: 20, rate: 22, gst: 14, total: 24 } as const;

export function Sample1Page({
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
  const v = model.v;
  const phone = [v.phone ? settings.phone : "", v.email ? settings.email : ""].filter(Boolean).join("   ");
  // Fix 311: widened figure columns when "Widen number columns to fit big amounts" is on
  const cols = model.colsMm ?? Object.values(S1_COLS);
  return (
    <div className="g-frame g1">
      <header className="g-head">
        <div className="g-head-logo">{v.logo && settings.logo_url ? <img src={settings.logo_url} alt="" className="g-logo" /> : null}</div>
        <div className="g-head-co">
          {v.companyName ? <div className="g-co-name">{settings.company_name}</div> : null}
          {v.address && settings.address ? <div className="g-co-line">{settings.address}</div> : null}
          {phone ? <div className="g-co-line">{phone}</div> : null}
          {model.websiteText ? <div className="g-co-line">{model.websiteText}</div> : null}
          {settings.vat_trn ? <div className="g-co-line"><b>GSTIN :</b> {settings.vat_trn}</div> : null}
        </div>
        <div className="g-head-logo" />
      </header>

      <table className="g-bar">
        <tbody>
          <tr>
            <th className="g-bar-l">{model.companyPan ? `PAN : ${model.companyPan}` : ""}</th>
            <th className="g-bar-c">{model.title}</th>
            <th className="g-bar-r">{model.copyLabel}</th>
          </tr>
        </tbody>
      </table>

      <EInvoiceStrip eInvoice={model.eInvoice} />

      <div className="g-parties">
        <div className="g-party g-party-l">
          <Row label="Name" strong>{doc.customerName}</Row>
          <Row label="Address">{doc.customerAddress || "-"}</Row>
          {doc.customerPhone ? <Row label="Phone">{doc.customerPhone}</Row> : null}
          <Row label="GSTIN">{doc.customerTrn || "Unregistered"}</Row>
          {model.placeText ? <Row label="Place of Supply">{model.placeText}</Row> : null}
          {model.shipTo ? <Row label="Ship to" strong>{shipToLines(model.shipTo).join(", ")}</Row> : null}
        </div>
        <div className="g-party g-party-r">
          <Row label={model.noLabel} strong>{doc.no}</Row>
          <Row label={model.dateLabel}>{formatDate(doc.date)}{model.timeText ? `  ${model.timeText}` : ""}</Row>
          {doc.invoiceNo ? <Row label="Against Invoice">{doc.invoiceNo}{doc.invoiceDate ? ` · ${formatDate(doc.invoiceDate)}` : ""}</Row> : null}
          {v.poNo && doc.poNo ? <Row label="PO No.">{doc.poNo}</Row> : null}
          {v.doNo && doc.doNo ? <Row label="D/O No.">{doc.doNo}</Row> : null}
          {v.terms && doc.terms ? <Row label={model.kind === "credit-note" ? "Reason" : "Terms"}>{doc.terms}</Row> : null}
          {model.transport.map((t) => <Row key={t.label} label={t.label}>{t.value}</Row>)}
        </div>
      </div>

      <table className="g-th g-fixed">
        <colgroup>
          {cols.map((w, i) => <col key={i} style={{ width: `${w}mm` }} />)}
        </colgroup>
        <thead>
          <tr>
            {v.col.sn === false ? null : <th>{v.label("sn", "Sr. No.")}</th>}
            <th className="g-left">Name of Product / Service</th>
            <th>HSN / SAC</th>
            {v.col.qty === false ? null : <th>{v.label("qty", "Qty")}</th>}
            {v.col.rate === false ? null : <th className="g-right">{v.label("rate", "Rate")}</th>}
            {v.col.gstPct === false ? null : <th>{v.label("gstPct", "GST %")}</th>}
            <th className="g-right">Total</th>
          </tr>
        </thead>
      </table>

      <div className="g-items">
        {columnLines(cols).map((x) => <span key={x} className="g-vline" style={{ left: `${x}mm` }} />)}
        <table className="g-fixed g-body" style={{ fontSize: `${model.fontPt}pt` }}>
          <colgroup>
            {cols.map((w, i) => <col key={i} style={{ width: `${w}mm` }} />)}
          </colgroup>
          <tbody>
            {model.carryForward && broughtIn > 0 ? <BroughtRow span={cols.length} model={model} amount={broughtIn} /> : null}
            {items.map((it) => (
              <tr key={it.sn}>
                {v.col.sn === false ? null : <td className="g-center">{it.sn}</td>}
                <td className="g-left">
                  <div className="g-desc">{it.display}</div>
                  {it.extra ? <div className="g-extra">{it.extra}</div> : null}
                </td>
                <td className="g-center">{it.hsnCode || ""}</td>
                {v.col.qty === false ? null : <td className="g-center">{`${it.quantity}${it.unit ? ` ${it.unit}` : ""}`}</td>}
                {v.col.rate === false ? null : <td className="g-right"><MarkAmount role="detail" text={model.fmt(it.unitPrice)} mark={mark} /></td>}
                {v.col.gstPct === false ? null : <td className="g-center">{it.taxParts?.length ? gstRateText(it) : it.vatRate == null ? "" : `${it.vatRate}%`}</td>}
                <td className="g-right"><MarkAmount role="detail" text={model.fmt(it.amount)} mark={mark} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isLast ? (
        <>
          <table className="g-total g-fixed">
            <colgroup>
              {cols.map((w, i) => <col key={i} style={{ width: `${w}mm` }} />)}
            </colgroup>
            <tbody>
              <tr>
                {v.col.sn === false ? null : <td />}
                <td className="g-left g-bold">Total</td>
                <td />
                {v.col.qty === false ? null : <td className="g-center g-bold">{model.sumQty}</td>}
                {v.col.rate === false ? null : <td />}
                {v.col.gstPct === false ? null : <td />}
                <td className="g-right g-bold"><MarkAmount text={model.fmt(model.sumTaxable)} mark={mark} /></td>
              </tr>
            </tbody>
          </table>
          {v.words ? <div className="g-words"><b>Total in words :</b> {model.words}</div> : null}

          {model.showSummary ? <TaxSummary model={model} /> : null}
          {model.notesText ? <div className="g-notes"><b>Notes :</b> {model.notesText}</div> : null}

          <div className="g-lower">
            <div className="g-lower-l">
              <div className="g-decl">{model.declaration}</div>
              {v.signCompany ? (
                <div className="g-sign">
                  <div className="g-sign-for">For {settings.company_name}</div>
                  <div className="g-sign-marks">
                    {settings.stamp_url && settings.show_stamp_on_pdf !== false ? <img src={settings.stamp_url} alt="" className="g-stamp" /> : null}
                    {settings.signature_url ? <img src={settings.signature_url} alt="" className="g-autograph" /> : null}
                  </div>
                  <div className="g-sign-cap">{v.signText || "Authorised Signatory"}</div>
                </div>
              ) : null}
              {model.upiUri ? (
                <div className="g-upi">
                  <QrSvg text={model.upiUri} mm={24} />
                  <div>
                    <div className="g-bold">Pay using UPI</div>
                    <div className="g-upi-id">{model.upiId}</div>
                  </div>
                </div>
              ) : null}
            </div>
            <div className="g-lower-r">
              {model.discount > 0 ? <div className="g-tot-row"><span>Total before discount</span><span><MarkAmount text={model.fmt(model.taxable + model.discount)} mark={mark} /></span></div> : null}
              {model.discount > 0 ? <div className="g-tot-row"><span>Discount given</span><span><MarkAmount text={model.fmt(model.discount)} mark={mark} /></span></div> : null}
              <div className="g-tot-row"><span>Taxable Amount</span><span><MarkAmount text={model.fmt(model.taxable)} mark={mark} /></span></div>
              {model.taxRows.map((t) => (
                <div key={t.label} className="g-tot-row"><span>Add : {t.label}</span><span><MarkAmount text={model.fmt(t.amount)} mark={mark} /></span></div>
              ))}
              <div className="g-tot-row g-bold"><span>Total Tax</span><span><MarkAmount text={model.fmt(model.totalTax)} mark={mark} /></span></div>
              {model.beforeRound ? <div className="g-tot-row"><span>{model.beforeRound.label}</span><span><MarkAmount text={model.fmt(model.beforeRound.amount)} mark={mark} /></span></div> : null}
              {Math.abs(model.roundOff) > 0.005 ? <div className="g-tot-row"><span>Round Off</span><span><MarkAmount text={model.fmt(model.roundOff)} mark={mark} /></span></div> : null}
              <div className="g-tot-grand"><span>Total Amount After Tax</span><MarkAmount text={model.fmt(model.total)} mark={mark} /></div>
              <div className="g-eoe">(E &amp; O.E.)</div>
            </div>
          </div>

          <SignStrip v={v} customer={false} />
          <div className="g-bottom">
            {v.signCustomer ? <div className="g-cust-sign">{v.custSignText || "Customer Signature"}</div> : <div />}
            <div className="g-bank">
              {model.bank.length ? model.bank.map((l) => <div key={l}>{l}</div>) : null}
            </div>
          </div>
          <div className="g-thanks">Thank you for your business.</div>
        </>
      ) : (
        <>
          {model.sigOnCont ? <ContSigns model={model} settings={settings} /> : null}
          <ContBar model={model} className="" pageIndex={pageIndex} pageCount={pageCount} carried={carriedOut} />
        </>
      )}
    </div>
  );
}

function gstRateText(it: GstSheetItem): string {
  const seen = new Set<string>();
  let sum = 0;
  for (const p of it.taxParts || []) {
    if (seen.has(p.component)) continue;
    seen.add(p.component);
    sum += Number(p.rate || 0);
  }
  return `${Math.round(sum * 100) / 100}%`;
}
