import { PaidStamp } from "@/components/received-stamp";
import { paidStampShown, PAID_DEFAULTS } from "@/lib/paid-stamp";
/**
 * India GST invoice sheets. PrintSheet hands over here when the company uses a gst-* layout and the document is
 * one the GST layouts draw (invoice, proforma, quotation, credit and debit note). One A4 article per page; the
 * page box, print rules and the data-print-ready marker are the ones every other layout already uses.
 */
import type { CSSProperties } from "react";
import { asAccent, borderCss, currencyMarkUrl, parsePrintOpts, type PrintDoc } from "@/lib/invoice-theme";
import { buildGstModel, type GstSheetKind } from "@/lib/gst-sheet-model";
import { footerLine, pageExtrasAttrs } from "@/lib/page-extras";
import type { GstLayoutId } from "@/lib/gst-layouts";
import type { Setting } from "@/lib/types";
import { Sample1Page } from "./gst-sample1";
import { StandardGstPage } from "./gst-tally";
import { ProfessionalPage } from "./gst-professional";
import { CorporateGstPage } from "./gst-zoho";
import { EwayPage } from "./gst-eway";
import { formatPcClock, usePcTimeZone } from "@/lib/pc-time";
import "./gst-sheet.css";

export function gstPageCount(kind: GstSheetKind, layout: GstLayoutId, settings: Setting, doc: PrintDoc): number {
  const m = buildGstModel(kind, layout, settings, doc);
  return m.pages.length * m.copies.length + (m.eWay ? 1 : 0);
}

export function GstSheet({ kind, layout, settings, doc }: { kind: GstSheetKind; layout: GstLayoutId; settings: Setting; doc: PrintDoc }) {
  const zone = usePcTimeZone();
  const built = buildGstModel(kind, layout, settings, doc);
  // Fix 359: the optional time line (the time the invoice was first saved)
  const model = built.v.time && doc.createdAt ? { ...built, timeText: formatPcClock(doc.createdAt, zone) } : built;
  const mark = currencyMarkUrl(settings.currency_symbol, settings.currency);
  const accent = asAccent(settings.invoice_accent);
  const pageCount = model.pages.length;
  // Fix 357: a printed set of copies (original / duplicate / triplicate): the same pages once per label; page numbers count inside a copy
  return (
    <>
      {model.copies.flatMap((copy, copyIndex) => model.pages.map((page, pageIndex) => {
        const m = copy === model.copyLabel ? model : { ...model, copyLabel: copy };
        return (
        <article
          key={`c${copyIndex}-p-${pageIndex}`}
          className={`invoice-a4 invoice-page layout-${layout} gst-sheet${!model.expand && page.isLast ? " g-compact" : ""}${model.numberGapPt != null ? " g-fit-gap" : ""}${model.v.totalsPt ? " g-tot-custom" : ""}${pageExtrasAttrs(model.pageExtras).className}`}
          data-print-ready={doc.no ? "1" : "0"}
          data-page={`${pageIndex + 1}-${pageCount}`}
          data-page-count={pageCount}
          data-copy={copyIndex + 1}
          dir="ltr"
          lang="en"
          style={{ "--inv-accent": accent, "--inv-line": borderCss(parsePrintOpts(settings.invoice_print_opts).borderMm), ...(model.numberGapPt != null ? { "--fit-gap": `${model.numberGapPt}pt` } : {}), ...(model.v.totalsPt ? { "--g-tot-pt": `${model.v.totalsPt}pt` } : {}), ...pageExtrasAttrs(model.pageExtras).style } as CSSProperties}
        >
          {layout === "gst-tally" ? (
            <StandardGstPage model={m} settings={settings} doc={doc} mark={mark} items={page.items} isLast={page.isLast} pageIndex={pageIndex} pageCount={pageCount} broughtIn={page.broughtIn} carriedOut={page.carriedOut} />
          ) : layout === "gst-professional" ? (
            <ProfessionalPage model={m} settings={settings} doc={doc} mark={mark} items={page.items} isLast={page.isLast} pageIndex={pageIndex} pageCount={pageCount} broughtIn={page.broughtIn} carriedOut={page.carriedOut} />
          ) : layout === "gst-zoho" ? (
            <CorporateGstPage model={m} settings={settings} doc={doc} mark={mark} items={page.items} isLast={page.isLast} pageIndex={pageIndex} pageCount={pageCount} broughtIn={page.broughtIn} carriedOut={page.carriedOut} />
          ) : (
            // gst-sample2 draws as the GST Tax Invoice until its own file is added.
            <Sample1Page model={m} settings={settings} doc={doc} mark={mark} items={page.items} isLast={page.isLast} pageIndex={pageIndex} pageCount={pageCount} broughtIn={page.broughtIn} carriedOut={page.carriedOut} />
          )}
          {page.isLast && kind === "invoice" && doc.receivedInFull === true && paidStampShown(parsePrintOpts(settings.invoice_print_opts), settings) ? <PaidStamp config={parsePrintOpts(settings.invoice_print_opts).paidStamp || PAID_DEFAULTS} date={doc.paidOn || doc.date} arabicOk={false} /> : null}
          {footerLine(model.pageExtras, pageIndex + 1, pageCount) ? <div className="px-footer" dir="ltr">{footerLine(model.pageExtras, pageIndex + 1, pageCount)}</div> : null}
        </article>
        );
      }).concat(model.eWay && copyIndex === 0 ? [(
        <article
          key="eway"
          className="invoice-a4 invoice-page layout-gst-eway gst-sheet"
          data-print-ready={doc.no ? "1" : "0"}
          data-page={`${pageCount}-${pageCount}`}
          data-page-count={pageCount}
          data-copy={1}
          dir="ltr"
          lang="en"
          style={{ "--inv-line": borderCss(parsePrintOpts(settings.invoice_print_opts).borderMm) } as CSSProperties}
        >
          <EwayPage model={model} settings={settings} doc={doc} />
        </article>
      )] : []))}
    </>
  );
}
