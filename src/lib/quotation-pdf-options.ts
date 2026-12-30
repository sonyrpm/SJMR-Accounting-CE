export type QuotationPdfOptions={mode:"newcw"|"headerless";topMm:number;bottomMm:number;fit:"contain"|"cover";pageNumbers:boolean;officeImages?:boolean};
export function quotationPdfOptions(raw?:unknown,legacy=false):QuotationPdfOptions {
  const r=raw&&typeof raw==="object"?raw as Partial<QuotationPdfOptions>:{};
  return {mode:r.mode==="headerless"?r.mode:legacy?"headerless":"newcw",topMm:r.topMm==null?35:Number(r.topMm),bottomMm:r.bottomMm==null?30:Number(r.bottomMm),fit:r.fit==="cover"?"cover":"contain",pageNumbers:r.pageNumbers!==false,officeImages:r.officeImages===true};
}
export function validateQuotationPdfOptions(raw:unknown,legacy=false):QuotationPdfOptions {
  const options=quotationPdfOptions(raw,legacy);
  if(raw!=null&&(typeof raw!=="object"||Array.isArray(raw)))throw new Error("Invalid quotation PDF options");
  const r=raw as Partial<QuotationPdfOptions>|undefined;
  if(r?.mode!=null&&!["newcw","headerless"].includes(r.mode))throw new Error("Choose a quotation PDF header mode");
  if(![options.topMm,options.bottomMm].every(n=>Number.isFinite(n)&&n>=0&&n<=80))throw new Error("PDF top and bottom space must be between 0 and 80 mm");
  if(r?.fit!=null&&!["contain","cover"].includes(r.fit))throw new Error("Invalid letterhead fit");
  if(r?.pageNumbers!=null&&typeof r.pageNumbers!=="boolean")throw new Error("Invalid PDF page-number option");
  if(r?.officeImages!=null&&typeof r.officeImages!=="boolean")throw new Error("Invalid Office signature/stamp option");
  return options;
}
