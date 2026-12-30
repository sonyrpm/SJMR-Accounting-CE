import { asLang, caption, parsePrintOpts, type PrintDoc } from "@/lib/invoice-theme";
import { quotationHeaderPlan, type QuotationHeaderPlan } from "@/lib/quotation-header";
import { packMeta } from "@/lib/tax/meta";
import { formatDate } from "@/lib/utils";
import type { Setting } from "@/lib/types";

/** Uses the same company-header classes, options and CSS rules as the invoice New CW layout. */
export function QuotationCWHeader({settings,doc,page,pages,plan:input}:{settings:Setting;doc:PrintDoc;draft:boolean;page:number;pages:number;plan?:QuotationHeaderPlan}) {
  const plan = input || quotationHeaderPlan(settings,doc), opts = parsePrintOpts(settings.invoice_print_opts), lang = asLang(settings.invoice_lang);
  const label = (en:string,ar:string) => caption(lang,en,ar);
  const showPage = doc.quotation?.pdfOptions?.pageNumbers !== false;
  const full = page === 0 || plan.repeat;
  const taxLabel = packMeta(settings.tax_regime).taxIdLabel;
  if (!full) return <header className="qp-cw-cont" style={{minHeight:`${plan.shortMm}mm`}}><b>{doc.no}</b><span>{formatDate(doc.date)}</span>{showPage ? <span>{page+1} / {pages}</span> : null}</header>;
  const title = <div className="invoice-doc-title"><div className="invoice-title-en">{label("QUOTATION","عرض سعر")}</div></div>;
  return <div className="qp-cw-header" style={{minHeight:`${plan.fullMm}mm`}}>
    {title}
    {!plan.letterhead ? <header className="invoice-head"><div className="invoice-brand">
      {opts.logo && settings.logo_url ? <img src={settings.logo_url} alt="" className="invoice-logo" width={96} height={96}/> : null}
      <div className="min-w-0">
        {opts.companyName ? <div className="invoice-company">{settings.company_name}</div> : null}
        {opts.companyName && lang !== "en" && settings.company_name_ar ? <div className="invoice-company-ar invoice-ar" dir="rtl" lang="ar">{settings.company_name_ar}</div> : null}
        {opts.address && settings.address ? <div className="invoice-brand-meta newcw-addr">{settings.address}</div> : null}
        {opts.phone && settings.phone ? <div className="invoice-brand-meta">{label("Phone","هاتف")}: <span className="inv-ltr" dir="ltr">{settings.phone}</span></div> : null}
        {opts.email && settings.email ? <div className="invoice-brand-meta">{label("Email","البريد")}: <span className="inv-ltr" dir="ltr">{settings.email}</span></div> : null}
        {opts.trn && settings.vat_trn ? <div className="invoice-trn">{label(taxLabel,"الرقم الضريبي")}: <span className="inv-ltr" dir="ltr">{settings.vat_trn}</span></div> : null}
        {opts.showWebsite && settings.website ? <div className="invoice-brand-meta newcw-web">{label("Web","الموقع")}: <span className="inv-ltr" dir="ltr">{settings.website}</span></div> : null}
      </div>
    </div></header> : null}
    <section className="invoice-meta"><div className="invoice-bill"><div className="invoice-kicker">{label("Quotation To:","عرض السعر إلى:")}</div>
      <div className="invoice-bill-name">{doc.customerName || "—"}</div>
      {doc.customerAddress ? <div className="invoice-bill-meta">{doc.customerAddress}</div> : null}
      {doc.customerPhone ? <div className="invoice-bill-meta">{label("Contact No","رقم الاتصال")}: <span className="inv-ltr" dir="ltr">{doc.customerPhone}</span></div> : null}
      {doc.customerTrn ? <div className="invoice-bill-meta">{label(taxLabel,"الرقم الضريبي")}: <span className="inv-ltr" dir="ltr">{doc.customerTrn}</span></div> : null}
    </div><div className="newcw-details"><div className="invoice-kicker">{label("Quotation Details","تفاصيل عرض السعر")}</div><dl className="newcw-rows">
      {[[label("Quotation No.","رقم العرض"),doc.no],[label("Date","التاريخ"),formatDate(doc.date)],[label("Valid until","صالح حتى"),doc.validUntil ? formatDate(doc.validUntil) : "—"],...(showPage ? [[label("Page","الصفحة"),`${page+1} / ${pages}`]] : [])].map(([name,value])=><div className="newcw-row" key={name}><dt>{name}:</dt><dd dir="ltr">{value}</dd></div>)}
    </dl></div></section>
  </div>;
}
