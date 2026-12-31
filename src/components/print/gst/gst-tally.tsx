/**
 * Standard GST (layout gst-tally): the boxed tax invoice. Seller and buyer on the left, invoice details on the
 * right, item table with the tax rows under the items, amount in words, HSN / SAC tax summary, tax in words, bank
 * details, declaration and signature. Drawn only for India (GST) companies; own file.
 */
import type { PrintDoc } from "@/lib/invoice-theme";
import type { Setting } from "@/lib/types";
import type { GstSheetItem, GstSheetModel } from "@/lib/gst-sheet-model";
import { formatDate } from "@/lib/utils";
import { columnLines } from "@/lib/gst-fit";
import { MarkAmount, QrSvg, TaxSummary, BroughtRow, ContBar, ContSigns, SignStrip, EInvoiceStrip } from "./gst-parts";

/** Column widths in millimetres (188 in all). */
export const STANDARD_COLS = { sn: 11, name: 68, hsn: 22, qty: 22, rate: 22, per: 10, amount: 33 } as const;

export function StandardGstPage({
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
  // Fix 359: hidden columns are already taken out of the widths (their room goes to the description)
  const cols = model.colsMm ?? Object.values(STANDARD_COLS);
  const v = model.v;
  const eInv = model.eInvoice;
  const blank = (n: number) => Array.from({ length: n }, (_, i) => <td key={i} />);
  // empty cells between the description column and the amount: HSN + the shown quantity / rate / per columns
  const midBlank = 1 + (v.col.qty === false ? 0 : 1) + (v.col.rate === false ? 0 : 1) + (v.col.unit === false ? 0 : 1);
  const lead = v.col.sn === false ? 0 : 1;
  return (
    <div className="g-frame gt">
      <div className="gt-title">
        <span className="gt-title-c">{model.title}</span>
        <span className="gt-title-r">{model.copyLabel}</span>
      </div>

      <EInvoiceStrip eInvoice={eInv} />

      <div className="gt-top">
        <div className="gt-left">
          <div className="gt-seller">
            {v.logo && settings.logo_url ? <img src={settings.logo_url} alt="" className="gt-logo" /> : null}
            <div>
              {v.companyName ? <div className="gt-co">{settings.company_name}</div> : null}
              {v.address && settings.address ? <div>{settings.address}</div> : null}
              {v.phone && settings.phone ? <div>Phone : {settings.phone}</div> : null}
              {settings.vat_trn ? <div>GSTIN/UIN : {settings.vat_trn}</div> : null}
              {model.companyStateText ? <div>State Name : {model.companyStateText}</div> : null}
              {v.email && settings.email ? <div>E-Mail : {settings.email}</div> : null}
              {model.websiteText ? <div>Website : {model.websiteText}</div> : null}
            </div>
          </div>
          {model.shipTo ? (
            <div className="gt-ship">
              <div className="gt-cap">Consignee (Ship to)</div>
              {model.shipTo.name ? <div className="gt-co">{model.shipTo.name}</div> : null}
              {model.shipTo.address ? <div style={{ whiteSpace: "pre-line" }}>{model.shipTo.address}</div> : null}
              {model.shipTo.gstin ? <div>GSTIN/UIN : {model.shipTo.gstin}</div> : null}
              {model.shipTo.state ? <div>State Name : {model.shipTo.state}</div> : null}
            </div>
          ) : null}
          <div className="gt-buyer">
            <div className="gt-cap">Buyer (Bill to)</div>
            <div className="gt-co">{doc.customerName}</div>
            {doc.customerAddress ? <div>{doc.customerAddress}</div> : null}
            {doc.customerPhone ? <div>Phone : {doc.customerPhone}</div> : null}
            <div>GSTIN/UIN : {doc.customerTrn || "Unregistered"}</div>
            {model.placeStateText ? <div>Place of Supply : {model.placeStateText}</div> : null}
          </div>
        </div>
        <div className="gt-right">
          <div className="gt-meta">
            <div className="gt-cell"><span>{model.noLabel}</span><b>{doc.no}</b></div>
            <div className="gt-cell"><span>Dated</span><b>{formatDate(doc.date)}</b>{model.timeText ? <i className="gt-time">{model.timeText}</i> : null}</div>
            {model.kind === "credit-note" || !v.doNo ? null : <div className="gt-cell"><span>Delivery Note</span><b>{doc.doNo || ""}</b></div>}
            {v.terms ? <div className="gt-cell"><span>{model.kind === "credit-note" ? "Reason" : "Mode/Terms of Payment"}</span><b>{doc.terms || ""}</b></div> : null}
            {model.kind === "credit-note" || !v.poNo ? null : <div className="gt-cell"><span>Buyer&apos;s Order No.</span><b>{doc.poNo || ""}</b></div>}
            <div className="gt-cell"><span>{doc.invoiceNo ? "Against Invoice" : "Reference"}</span><b>{doc.invoiceNo || ""}{doc.invoiceDate ? ` · ${formatDate(doc.invoiceDate)}` : ""}</b></div>
            {model.transport.map((t) => <div key={t.label} className="gt-cell"><span>{t.label}</span><b>{t.value}</b></div>)}
          </div>
        </div>
      </div>

      <table className="g-th g-fixed gt-th">
        <colgroup>{cols.map((w, i) => <col key={i} style={{ width: `${w}mm` }} />)}</colgroup>
        <thead>
          <tr>
            {v.col.sn === false ? null : <th>{v.label("sn", "Sl No.")}</th>}
            <th className="g-left">Description of Goods</th>
            <th>HSN/SAC</th>
            {v.col.qty === false ? null : <th>{v.label("qty", "Quantity")}</th>}
            {v.col.rate === false ? null : <th className="g-right">{v.label("rate", "Rate")}</th>}
            {v.col.unit === false ? null : <th>{v.label("unit", "per")}</th>}
            <th className="g-right">Amount</th>
          </tr>
        </thead>
      </table>

      <div className="g-items">
        {columnLines(cols).map((x) => <span key={x} className="g-vline" style={{ left: `${x}mm` }} />)}
        <table className="g-fixed g-body" style={{ fontSize: `${model.fontPt}pt` }}>
          <colgroup>{cols.map((w, i) => <col key={i} style={{ width: `${w}mm` }} />)}</colgroup>
          <tbody>
            {model.carryForward && broughtIn > 0 ? <BroughtRow span={cols.length} model={model} amount={broughtIn} /> : null}
            {items.map((it) => (
              <tr key={it.sn}>
                {v.col.sn === false ? null : <td className="g-center">{it.sn}</td>}
                <td className="g-left">
                  <div className="g-desc g-bold">{it.display}</div>
                  {it.extra ? <div className="g-extra">{it.extra}</div> : null}
                </td>
                <td className="g-center">{it.hsnCode || ""}</td>
                {v.col.qty === false ? null : <td className="g-right g-bold">{`${it.quantity}${it.unit ? ` ${it.unit}` : ""}`}</td>}
                {v.col.rate === false ? null : <td className="g-right"><MarkAmount role="detail" text={model.fmt(it.unitPrice)} mark={mark} /></td>}
                {v.col.unit === false ? null : <td className="g-center">{it.unit || ""}</td>}
                <td className="g-right g-bold"><MarkAmount role="detail" text={model.fmt(it.amount)} mark={mark} /></td>
              </tr>
            ))}
            {isLast && model.discount > 0 ? (
              <tr>
                {blank(lead)}<td className="g-right g-italic">Less : Discount</td>{blank(midBlank)}
                <td className="g-right g-bold">(-)<MarkAmount text={model.fmt(model.discount)} mark={mark} /></td>
              </tr>
            ) : null}
            {isLast
              ? model.taxRows.map((t) => (
                  <tr key={t.label}>
                    {blank(lead)}
                    <td className="g-right g-bold g-italic">{t.label}</td>
                    {blank(midBlank)}
                    <td className="g-right g-bold"><MarkAmount text={model.fmt(t.amount)} mark={mark} /></td>
                  </tr>
                ))
              : null}
            {isLast && model.beforeRound ? (
              <tr>
                {blank(lead)}<td className="g-right g-italic">{model.beforeRound.label}</td>{blank(midBlank)}
                <td className="g-right g-bold"><MarkAmount text={model.fmt(model.beforeRound.amount)} mark={mark} /></td>
              </tr>
            ) : null}
            {isLast && Math.abs(model.roundOff) > 0.005 ? (
              <tr>
                {blank(lead)}<td className="g-right g-italic">Round Off</td>{blank(midBlank)}
                <td className="g-right g-bold"><MarkAmount text={model.fmt(model.roundOff)} mark={mark} /></td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {isLast ? (
        <>
          <table className="g-total g-fixed gt-total">
            <colgroup>{cols.map((w, i) => <col key={i} style={{ width: `${w}mm` }} />)}</colgroup>
            <tbody>
              <tr>
                {blank(lead)}
                <td className="g-right g-bold">Total</td>
                <td />
                {v.col.qty === false ? null : <td className="g-right g-bold">{model.sumQty}</td>}
                {blank((v.col.rate === false ? 0 : 1) + (v.col.unit === false ? 0 : 1))}
                <td className="g-right g-bold"><MarkAmount text={model.fmt(model.total)} mark={mark} /></td>
              </tr>
            </tbody>
          </table>
          {v.words ? (
            <div className="gt-words">
              <div className="gt-words-eoe"><span>Amount Chargeable (in words)</span><span>E. &amp; O.E</span></div>
              <div className="g-bold">{model.currency} {model.words}</div>
            </div>
          ) : null}
          {model.showSummary ? <TaxSummary model={model} /> : null}
          {v.words ? <div className="gt-taxwords"><span>Tax Amount (in words) :</span> <b>{model.currency} {model.taxWords}</b></div> : null}
          {model.notesText ? <div className="g-notes"><b>Notes :</b> {model.notesText}</div> : null}
          <div className="gt-bottom">
            <div className="gt-bottom-l">
              {model.companyPan ? <div>Company&apos;s PAN : <b>{model.companyPan}</b></div> : null}
              <div className="gt-cap">Declaration</div>
              <div>{model.declaration}</div>
              {model.upiUri ? (
                <div className="g-upi">
                  <QrSvg text={model.upiUri} mm={22} />
                  <div><div className="g-bold">Pay using UPI</div><div className="g-upi-id">{model.upiId}</div></div>
                </div>
              ) : null}
            </div>
            <div className="gt-bottom-r">
              {model.bank.length ? (
                <div className="gt-bank">
                  <div className="gt-cap">Company&apos;s Bank Details</div>
                  {model.bank.map((l) => <div key={l}>{l}</div>)}
                </div>
              ) : null}
              {v.signCompany ? (
                <div className="gt-sign">
                  <div className="g-sign-for">for {settings.company_name}</div>
                  <div className="g-sign-marks">
                    {settings.stamp_url && settings.show_stamp_on_pdf !== false ? <img src={settings.stamp_url} alt="" className="g-stamp" /> : null}
                    {settings.signature_url ? <img src={settings.signature_url} alt="" className="g-autograph" /> : null}
                  </div>
                  <div className="g-sign-cap">{v.signText || "Authorised Signatory"}</div>
                </div>
              ) : null}
            </div>
          </div>
          <SignStrip v={v} customer={v.signCustomer} />
          <div className="gt-foot">{model.generatedLine}</div>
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
