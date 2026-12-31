/**
 * Corporate GST (layout gst-zoho): the modern look for India. Soft blue swoosh and big title on the right,
 * two-tone company name, small coloured labels, a coloured table head with clean row lines, totals on the right,
 * amount in words, bank and terms boxes, UPI QR and two signature lines. India (GST) companies only; own file.
 */
import type { PrintDoc } from "@/lib/invoice-theme";
import type { Setting } from "@/lib/types";
import type { GstSheetItem, GstSheetModel } from "@/lib/gst-sheet-model";
import { formatDate } from "@/lib/utils";
import { MarkAmount, QrSvg, TaxSummary, BroughtRow, ContBar, ContSigns, SignStrip, EInvoiceStrip, shipToLines } from "./gst-parts";

/** Column widths in millimetres (188 in all). */
export const CORPORATE_COLS = { sn: 9, name: 76, hsn: 22, qty: 22, rate: 23, gst: 14, amount: 22 } as const;

function gstRate(it: GstSheetItem): string {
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

export function CorporateGstPage({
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
  const cols = model.colsMm ?? Object.values(CORPORATE_COLS);
  const v = model.v;
  const words = String(settings.company_name || "").trim().split(/\s+/);
  const nameA = words.length > 1 ? words[0] : words[0] || "";
  const nameB = words.length > 1 ? words.slice(1).join(" ") : "";
  return (
    <div className="g-frame gz">
      <svg className="gz-swoosh" viewBox="0 0 120 60" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id={`gz-grad-${pageIndex}`} x1="0" y1="0" x2="1" y2="0.6">
            <stop offset="0" stopColor="#bfe0f6" />
            <stop offset="1" stopColor="#f4f9fd" />
          </linearGradient>
        </defs>
        <path d="M30 0 H120 V60 C 95 52, 40 40, 30 0 Z" fill={`url(#gz-grad-${pageIndex})`} />
      </svg>
      <header className="gz-head">
        <div className="gz-brand">
          {v.logo && settings.logo_url ? <img src={settings.logo_url} alt="" className="gz-logo" /> : null}
          <div>
            {v.companyName ? <div className="gz-name"><span className="gz-name-a">{nameA}</span>{nameB ? <> <span className="gz-name-b">{nameB}</span></> : null}</div> : null}
            {v.address && settings.address ? <div className="gz-line">{settings.address}</div> : null}
            {v.phone && settings.phone ? <div className="gz-line">Tel: {settings.phone}</div> : null}
            {v.email && settings.email ? <div className="gz-line">{settings.email}</div> : null}
            {model.websiteText ? <div className="gz-line">{model.websiteText}</div> : null}
            {settings.vat_trn ? <div className="gz-line gz-b">GSTIN: {settings.vat_trn}{model.companyPan ? `   ·   PAN: ${model.companyPan}` : ""}</div> : null}
          </div>
        </div>
        <div className="gz-title">
          <div className="gz-title-big">{model.title}</div>
          <div className="gz-title-no">{model.noLabel.replace(" No.", "")}: {doc.no}</div>
          {model.copyLabel ? <div className="gz-copy">{model.copyLabel}</div> : null}
        </div>
      </header>

      <EInvoiceStrip eInvoice={model.eInvoice} />
      <div className="gz-info">
        <div className="gz-cust">
          <div className="gz-lab">Customer :</div>
          <div className="gz-cust-name">{doc.customerName}</div>
          {doc.customerAddress ? <div className="gz-grey">{doc.customerAddress}</div> : null}
          {doc.customerPhone ? <div className="gz-grey">{doc.customerPhone}</div> : null}
          <div className="gz-grey">GSTIN: {doc.customerTrn || "Unregistered"}</div>
          {model.shipTo ? (
            <div className="gz-ship g-shipto">
              <div className="gz-lab">Ship to :</div>
              {shipToLines(model.shipTo).map((l, i) => <div key={i} className={i === 0 ? "gz-cust-name" : "gz-grey"}>{l}</div>)}
            </div>
          ) : null}
        </div>
        <div className="gz-meta">
          <div className="gz-meta-row"><span className="gz-lab">{model.noLabel.replace(" No.", "")} date</span><b>{formatDate(doc.date)}{model.timeText ? `  ${model.timeText}` : ""}</b></div>
          {model.placeText ? <div className="gz-meta-row"><span className="gz-lab">Place of supply</span><b>{model.placeText}</b></div> : null}
          {v.doNo && doc.doNo ? <div className="gz-meta-row"><span className="gz-lab">D/O no</span><b>{doc.doNo}</b></div> : null}
          {v.poNo && doc.poNo ? <div className="gz-meta-row"><span className="gz-lab">PO no</span><b>{doc.poNo}</b></div> : null}
          {v.terms && doc.terms ? <div className="gz-meta-row"><span className="gz-lab">{model.kind === "credit-note" ? "Reason" : "Terms"}</span><b>{doc.terms}</b></div> : null}
          {model.transport.map((t) => <div key={t.label} className="gz-meta-row"><span className="gz-lab">{t.label}</span><b>{t.value}</b></div>)}
          {doc.invoiceNo ? <div className="gz-meta-row"><span className="gz-lab">Against invoice</span><b>{doc.invoiceNo}{doc.invoiceDate ? ` · ${formatDate(doc.invoiceDate)}` : ""}</b></div> : null}
        </div>
      </div>

      <table className="gz-th g-fixed">
        <colgroup>{cols.map((w, i) => <col key={i} style={{ width: `${w}mm` }} />)}</colgroup>
        <thead>
          <tr>
            {v.col.sn === false ? null : <th>{v.label("sn", "#")}</th>}
            <th className="g-left">Item &amp; description</th>
            <th>HSN / SAC</th>
            {v.col.qty === false ? null : <th className="g-right">{v.label("qty", "Qty")}</th>}
            {v.col.rate === false ? null : <th className="g-right">{v.label("rate", "Rate")}</th>}
            {v.col.gstPct === false ? null : <th>{v.label("gstPct", "GST")}</th>}
            <th className="g-right">Amount</th>
          </tr>
        </thead>
      </table>

      <div className="g-items gz-items">
        <table className="g-fixed g-body gz-body" style={{ fontSize: `${model.fontPt}pt` }}>
          <colgroup>{cols.map((w, i) => <col key={i} style={{ width: `${w}mm` }} />)}</colgroup>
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
                {v.col.qty === false ? null : <td className="g-right">{`${it.quantity}${it.unit ? ` ${it.unit}` : ""}`}</td>}
                {v.col.rate === false ? null : <td className="g-right"><MarkAmount role="detail" text={model.fmt(it.unitPrice)} mark={mark} /></td>}
                {v.col.gstPct === false ? null : <td className="g-center">{gstRate(it)}</td>}
                <td className="g-right"><MarkAmount role="detail" text={model.fmt(it.amount)} mark={mark} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isLast ? (
        <>
          {model.showSummary ? <TaxSummary model={model} /> : null}
          <div className="gz-lower">
            <div className="gz-lower-l">
              {v.words ? <><div className="gz-lab">Amount in words</div>
              <div className="gz-words">{model.currency} {model.words}</div></> : null}
              {model.notesText ? <div className="gz-box"><div className="gz-lab">Notes</div><div style={{ whiteSpace: "pre-line" }}>{model.notesText}</div></div> : null}
              {model.bank.length || model.upiUri ? (
                <div className="gz-bankrow">
                  {model.bank.length ? (
                    <div className="gz-box gz-bank">
                      <div className="gz-lab">Bank details</div>
                      {model.bank.map((l) => <div key={l}>{l}</div>)}
                    </div>
                  ) : null}
                  {model.upiUri ? (
                    <div className="g-upi gz-upi">
                      <QrSvg text={model.upiUri} mm={20} />
                      <div><div className="g-bold">Pay using UPI</div><div className="g-upi-id">{model.upiId}</div></div>
                    </div>
                  ) : null}
                </div>
              ) : null}
              <div className="gz-box">
                <div className="gz-lab">Terms &amp; declaration</div>
                <div>{model.declaration}</div>
              </div>
            </div>
            <div className="gz-lower-r">
              <div className="gz-tot"><span>SubTotal</span><span><MarkAmount text={model.fmt(model.taxable + model.discount)} mark={mark} /></span></div>
              {model.discount > 0 ? <div className="gz-tot"><span>Discount</span><span>- <MarkAmount text={model.fmt(model.discount)} mark={mark} /></span></div> : null}
              {model.taxRows.map((t) => (
                <div key={t.label} className="gz-tot"><span>{t.label}</span><span><MarkAmount text={model.fmt(t.amount)} mark={mark} /></span></div>
              ))}
              {model.beforeRound ? <div className="gz-tot"><span>{model.beforeRound.label}</span><span><MarkAmount text={model.fmt(model.beforeRound.amount)} mark={mark} /></span></div> : null}
              {Math.abs(model.roundOff) > 0.005 ? <div className="gz-tot"><span>Round off</span><span><MarkAmount text={model.fmt(model.roundOff)} mark={mark} /></span></div> : null}
              <table className="gz-grand">
                <tbody>
                  <tr>
                    <th className="g-left">Total</th>
                    <th className="g-right"><MarkAmount text={model.fmt(model.total)} mark={mark} /></th>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          <SignStrip v={v} customer={false} />
          {v.signCustomer || v.signCompany ? (
            <div className="gz-signs">
              {v.signCustomer ? (
                <div className="gz-sign">
                  <div className="gz-sign-space" />
                  <div className="gz-sign-line" />
                  <div className="gz-sign-cap">{v.custSignText || "Customer signature"}</div>
                </div>
              ) : <div />}
              {v.signCompany ? (
                <div className="gz-sign">
                  <div className="gz-sign-space">
                    {settings.stamp_url && settings.show_stamp_on_pdf !== false ? <img src={settings.stamp_url} alt="" className="g-stamp" /> : null}
                    {settings.signature_url ? <img src={settings.signature_url} alt="" className="g-autograph" /> : null}
                  </div>
                  <div className="gz-sign-line" />
                  <div className="gz-sign-cap">{v.signText ? `${v.signText} · for ${settings.company_name}` : `Authorized signature · for ${settings.company_name}`}</div>
                </div>
              ) : <div />}
            </div>
          ) : null}
        </>
      ) : (
        <>
          {model.sigOnCont ? <ContSigns model={model} settings={settings} /> : null}
          <ContBar model={model} className="gz-cont" pageIndex={pageIndex} pageCount={pageCount} carried={carriedOut} />
        </>
      )}
    </div>
  );
}
