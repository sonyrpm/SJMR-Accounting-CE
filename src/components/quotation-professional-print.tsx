import { QuotationCWHeader } from "./quotation-cw-header";
import type { CSSProperties } from "react";
import type { Setting } from "@/lib/types";
import type { PrintDoc } from "@/lib/invoice-theme";
import { quotationExportModel } from "@/lib/quotation-export-model";
import { quotationPages, type QuotationBlock } from "@/lib/quotation-pages";

export function QuotationProfessionalPrint({ settings, doc, onPageCount }: { settings: Setting; doc: PrintDoc; onPageCount?: (count: number) => void }) {
  const model = quotationExportModel(settings, doc);
  const pages = quotationPages(model);
  const block = (b: QuotationBlock, key: number) => {
    if (b.kind === "text") return <section key={key} className="qp-text" style={{ minHeight: `${b.mm}mm` }}>{b.heading !== "Closing" ? <strong>{b.heading}</strong> : null}<div>{b.lines.join("\n")}</div></section>;
    if (b.kind === "totals") return <section key={key} className="qp-totals"><div className="qp-currency">All amounts in {model.currency}</div>{model.totals.map((row, i) => <div key={i} className={row.grand ? "qp-total-grand" : ""}><span>{row.label}</span><b>{model.fmt(row.value)}</b></div>)}<p>{model.words}</p></section>;
    if (b.kind === "signature") return <div key={key} className="qp-signatures">{model.signature.company ? <div>{model.signature.image ? <img src={model.signature.image} alt="" /> : null}{model.signature.stamp ? <img src={model.signature.stamp} alt="" /> : null}<span>{model.signature.companyText}</span></div> : null}{model.signature.customer ? <div><span>{model.signature.customerText}</span></div> : null}</div>;
    return null;
  };
  return <>
    <style>{QUOTATION_PRINT_CSS}</style>
    {pages.map((page, index) => {
      const groups: Array<QuotationBlock | QuotationBlock[]> = [];
      for (const b of page.blocks) {
        const previous = groups[groups.length - 1];
        if ((b.kind === "item" || b.kind === "specRow") && Array.isArray(previous) && previous[0]?.kind === b.kind) previous.push(b);
        else if (b.kind === "item" || b.kind === "specRow") groups.push([b]);
        else groups.push(b);
      }
      return <div key={index} className={`invoice-a4 invoice-page quotation-professional ${model.pdfHeader?.classes || ""}`} style={{"--qp-top":`${model.pdfHeader?.topMm ?? 25}mm`,"--inv-line":model.pdfHeader?.border,"--qp-bottom":`${model.pdfHeader?.bottomMm ?? 16}mm`} as CSSProperties} data-print-ready="1">
        <div className="qp-page-body">
          <QuotationCWHeader settings={settings} doc={doc} draft={model.draft} page={index} pages={pages.length} plan={model.pdfHeader}/>
          {groups.map((group, key) => Array.isArray(group) && group[0]?.kind === "specRow" ? <section key={key} className="qp-specification"><strong>{group[0].heading}</strong><table className="qp-specs"><colgroup><col style={{width:"60mm"}}/><col/></colgroup><tbody>{group.map((row,i)=>row.kind === "specRow" ? <tr key={i}><th>{row.label}</th><td>{row.lines.join("\n")}</td></tr> : null)}</tbody></table></section> : Array.isArray(group) ? <table key={key} className="qp-items"><colgroup><col style={{ width: "7mm" }} /><col style={{ width: "96mm" }} /><col style={{ width: "14mm" }} /><col style={{ width: "16mm" }} /><col style={{ width: "25mm" }} /><col style={{ width: "28mm" }} /></colgroup><thead><tr>{["No.", "Description / specification", "Qty", "Unit", "Rate", "Amount"].map((label) => <th key={label}>{label}</th>)}</tr></thead><tbody>{group.map((b, i) => {
            if (b.kind !== "item") return null;
            const line = model.lines[b.index];
            return <tr key={i}><td>{b.first ? b.index + 1 : "↳"}</td><td><div style={{ whiteSpace: "pre-wrap" }}>{b.lines.join("\n")}</div></td><td>{b.first ? line.quantity : ""}</td><td>{b.first ? line.unit : ""}</td><td>{b.first ? model.rateFmt(line.unitPrice) : ""}</td><td>{b.first ? model.fmt(line.amount) : ""}</td></tr>;
          })}</tbody></table> : block(group, key))}
          {model.details.pdfOptions?.pageNumbers !== false ? <div className="qp-page-number" style={{bottom:`${Math.max(10,(model.pdfHeader?.bottomMm||16)-8)}mm`}}>Page {index + 1} of {pages.length}</div> : null}
        </div>
      </div>;
    })}
  </>;
}

export const QUOTATION_PRINT_CSS = `
.invoice-a4.quotation-professional{width:210mm;min-height:297mm;height:297mm;padding:0;background:white;color:#152b37;font-family:Arial,"Noto Sans",sans-serif;font-size:9.5pt;line-height:4.8mm;box-sizing:border-box;position:relative;overflow:hidden}
.invoice-a4.invoice-page.quotation-professional{padding:0!important}
.quotation-professional *{box-sizing:border-box}
.quotation-professional .qp-page-body{z-index:1;padding:var(--qp-top,25mm) 12mm var(--qp-bottom,16mm);height:297mm;position:relative}
.quotation-professional .qp-cw-header{padding-bottom:3mm}
.quotation-professional .qp-cw-cont{display:flex;justify-content:space-between;gap:4mm;align-items:start;font-size:9pt}
.quotation-professional .qp-specification>strong{display:block;line-height:5mm;margin-bottom:4mm}
.quotation-professional .qp-specs{width:186mm;border-collapse:collapse;table-layout:fixed;font-size:9.5pt;line-height:4.8mm}
.quotation-professional .qp-specs th,.quotation-professional .qp-specs td{border:0.2mm solid #aeb9bf;padding:1.5mm 2mm;vertical-align:top;text-align:left;white-space:pre-wrap;overflow-wrap:anywhere}
.quotation-professional .qp-specs th{font-weight:600;background:#f3f5f6}
.quotation-professional .qp-components{display:grid;grid-template-columns:1fr 1fr;gap:4mm;padding-bottom:3mm}
.quotation-professional .qp-component{border:0.2mm solid #ccd4d8;padding:2mm;min-width:0}
.quotation-professional .qp-component>strong{display:block;font-size:9.5pt;line-height:5mm;margin-bottom:1mm;overflow-wrap:anywhere}
.quotation-professional .qp-component-body{display:flex;gap:2mm;align-items:start;font-size:9pt;line-height:4.2mm}
.quotation-professional .qp-component-body img{width:23mm;height:30mm;flex-shrink:0}
.quotation-professional .qp-component-body>div{min-width:0;white-space:pre-wrap;overflow-wrap:anywhere}
.quotation-professional .qp-document-head{display:flex;justify-content:space-between;gap:4mm;min-height:15mm;margin-bottom:5mm;border-bottom:0.5mm solid #0b777a;padding-bottom:3mm}
.quotation-professional h1{font-size:15pt;font-weight:bold;line-height:7mm;margin:0}
.quotation-professional .qp-document-head img{max-width:30mm;max-height:12mm;object-fit:contain}
.quotation-professional .qp-text{padding:0 0 4mm;white-space:pre-wrap;overflow-wrap:anywhere;line-height:4.8mm}
.quotation-professional .qp-text strong{display:block;font-weight:bold;line-height:5mm}
.quotation-professional .qp-items{width:186mm;border-collapse:collapse;table-layout:fixed;margin:0;padding:0;font-size:9.5pt;line-height:4.8mm}
.quotation-professional .qp-items th{font-size:8pt;line-height:5mm;padding:2mm 1mm;border-block:0.3mm solid #789399;text-align:left;font-weight:bold;overflow-wrap:anywhere}
.quotation-professional .qp-items td{vertical-align:top;border-bottom:0.2mm solid #d8e0e2;padding:2.5mm 1mm;overflow-wrap:anywhere;white-space:normal}
.quotation-professional .qp-items td:nth-child(3),.quotation-professional .qp-items td:nth-child(5),.quotation-professional .qp-items td:nth-child(6){text-align:right;font-variant-numeric:tabular-nums}
.quotation-professional .qp-totals{padding-top:3mm;break-inside:avoid}
.quotation-professional .qp-totals>div:not(.qp-currency){display:flex;justify-content:space-between;gap:4mm;line-height:7mm;margin-left:80mm}
.quotation-professional .qp-currency{text-align:right;font-size:8pt}
.quotation-professional .qp-total-grand{border-block:0.4mm solid #0b777a;font-size:11pt;font-weight:bold}
.quotation-professional .qp-totals p{font-size:8.5pt;margin:2mm 0 0;white-space:pre-wrap}
.quotation-professional .qp-signatures{display:flex;justify-content:space-between;gap:10mm;height:26mm;padding-top:5mm}
.quotation-professional .qp-signatures>div{flex:1;position:relative;display:flex;align-items:flex-end;gap:2mm}
.quotation-professional .qp-signatures span{display:block;border-top:0.2mm solid #9caeb0;width:100%;font-size:8pt}
.quotation-professional .qp-signatures img{position:absolute;bottom:6mm;left:5mm;max-height:14mm;max-width:25mm;object-fit:contain}
.quotation-professional .qp-page-number{position:absolute;bottom:10mm;right:12mm;font-size:8pt;color:#637780}
`;
