import {Field,Input} from "./ui";
import {quotationPdfOptions,type QuotationPdfOptions as PdfOptions} from "@/lib/quotation-pdf-options";
export function QuotationPdfOptions({value,onChange}:{value:PdfOptions;onChange:(value:PdfOptions)=>void;savedId?:string}) {
  const options=quotationPdfOptions(value);
  return <div className="space-y-3">
    <Field label="PDF header"><select aria-label="PDF header" className="w-full rounded-lg border border-border bg-white p-2 text-sm" value={options.mode} onChange={e=>onChange({...options,mode:e.target.value as PdfOptions["mode"]})}><option value="newcw">Company header</option><option value="headerless">Headerless / preprinted letterhead</option></select></Field>
    {options.mode!=="newcw"?<div className="grid grid-cols-2 gap-2"><Field label="Top space (mm)"><Input aria-label="PDF top space (mm)" type="number" min={0} max={80} value={options.topMm} onChange={e=>onChange({...options,topMm:Number(e.target.value)})}/></Field><Field label="Bottom space (mm)"><Input aria-label="PDF bottom space (mm)" type="number" min={0} max={80} value={options.bottomMm} onChange={e=>onChange({...options,bottomMm:Number(e.target.value)})}/></Field></div>:null}
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={options.pageNumbers} onChange={e=>onChange({...options,pageNumbers:e.target.checked})}/>PDF page numbers</label>
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={options.officeImages===true} onChange={e=>onChange({...options,officeImages:e.target.checked})}/>Include signature/stamp images in Word and Excel</label>
    <p className="text-xs text-muted">Off by default. Uses the enabled company signature and stamp (PNG/JPEG); company headers and footers stay omitted.</p>
  </div>;
}
