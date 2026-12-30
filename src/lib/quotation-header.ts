import { asLang, asTextSize, asTopMm, borderCss, parsePrintOpts, type PrintDoc } from "./invoice-theme.ts";
import { PAGE_PAD_TOP_MM, headerMm, CLASSIC_CALIB_MM } from "./print-paginate.ts";
import { quotationWrap } from "./quotation-pages.ts";
import { quotationPdfOptions } from "./quotation-pdf-options.ts";
import type { Setting } from "./types.ts";
export type QuotationHeaderPlan = { fullMm: number; shortMm: number; topMm: number; bottomMm: number; repeat: boolean; letterhead: boolean; classes: string; border: string };
export function quotationHeaderPlan(settings: Setting, doc: PrintDoc): QuotationHeaderPlan {
  const opts = parsePrintOpts(settings.invoice_print_opts);
  const pdf=quotationPdfOptions(doc.quotation?.pdfOptions,doc.quotation?.pdfLetterhead);
  const letterhead=pdf.mode!=="newcw";
  const logo = !letterhead && Boolean(opts.logo && settings.logo_url);
  const extra = (text: string, width: number, lineMm: number) => Math.max(0, quotationWrap(text || "", width).length - 1) * lineMm;
  const customerExtra = extra(doc.customerName, 72, 5) + extra(doc.customerAddress || "", 78, 4.8);
  const companyExtra = letterhead ? 0 : extra(opts.companyName ? settings.company_name : "", logo ? 105 : 130, 6) + extra(opts.address ? settings.address : "", logo ? 135 : 165, 4.8);
  const large = ["large", "xlarge"].includes(asTextSize(settings.invoice_text_size)) ? 12 : 0;
  const fullMm = Math.ceil(headerMm({showFullHeader:true,boxed:true,showLogo:logo}) + CLASSIC_CALIB_MM.newcw + customerExtra + companyExtra + large - (letterhead ? 18 : 0));
  return { fullMm, shortMm: 10, topMm: letterhead ? pdf.topMm : PAGE_PAD_TOP_MM + asTopMm(settings.invoice_top_mm), bottomMm: letterhead ? pdf.bottomMm : 16, repeat: opts.repeatHeader !== false, letterhead,
    classes: `size-${asTextSize(settings.invoice_text_size)} co-${asTextSize(settings.invoice_company_size)} ti-${asTextSize(settings.invoice_title_size)} lang-${asLang(settings.invoice_lang)}`,
    border: borderCss(opts.borderMm) };
}
