import type { QuotationExportModel } from "./quotation-export-model.ts";
export type QuotationBlock =
  | {kind:"specRow";heading:string;label:string;lines:string[];mm:number}
  | { kind: "text"; heading: string; lines: string[]; mm: number }
  | { kind: "item"; index: number; lines: string[]; first: boolean; mm: number }
  | { kind: "totals"; mm: number }
  | { kind: "signature"; mm: number };
export type QuotationPage = { blocks: QuotationBlock[]; usedMm: number };

/** Conservative glyph widths at 9.5 pt; explicit wrapping also protects unbroken model numbers. */
export function quotationWrap(text: string, widthMm: number): string[] {
  const limit = widthMm * 72 / 25.4;
  const lines: string[] = [];
  for (const paragraph of text.replace(/\r\n?/g, "\n").split("\n")) {
    let line = "", width = 0;
    for (const c of paragraph) {
      const em = /[MW@%\u0080-\uffff]/.test(c) ? 1.05 : /[il.,' :;!|]/.test(c) ? 0.4 : 0.75;
      if (line && width + em * 9.5 > limit) {
        const space = line.lastIndexOf(" ");
        const cut = space > 0 ? space + 1 : line.length;
        lines.push(line.slice(0, cut)); line = line.slice(cut);
        width = Array.from(line).reduce((sum, char) => sum + (/[MW@%\u0080-\uffff]/.test(char) ? 1.05 : /[il.,' :;!|]/.test(char) ? 0.4 : 0.75) * 9.5, 0);
      }
      line += c; width += em * 9.5;
    }
    lines.push(line);
  }
  return lines;
}

export function quotationPageCapacity(model:QuotationExportModel,page:number,legacy:number):number {
  const header=model.pdfHeader;if(!header)return legacy;
  return Math.max(75,297-header.topMm-header.bottomMm-3-(page===0||header.repeat?header.fullMm:header.shortMm));
}

/** Dedicated quotation pagination; never changes shared invoice calibration. */
export function quotationPages(model: QuotationExportModel): QuotationPage[] {
  const pages: QuotationPage[] = [{ blocks: [], usedMm: 0 }];
  const capacity = () => quotationPageCapacity(model, pages.length-1, 218);
  const add = (block: QuotationBlock) => {
    let page = pages[pages.length - 1];
    // Every page with item fragments has room for its repeated column header.
    const tableHead = block.kind === "item" && !page.blocks.some((b) => b.kind === "item") ? 9 : 0;
    if (page.usedMm + block.mm + tableHead > capacity() && page.blocks.length) {
      page = { blocks: [], usedMm: 0 }; pages.push(page);
    }
    page.usedMm += block.mm + (block.kind === "item" && !page.blocks.some((b) => b.kind === "item") ? 9 : 0);
    page.blocks.push(block);
  };
  const text = (heading: string, value: string) => {
    if (!value.trim()) return;
    const lines = quotationWrap(value, 181);
    for (let i = 0; i < lines.length; i += 12) {
      const part = lines.slice(i, i + 12);
      add({ kind: "text", heading: i ? `${heading} (continued)` : heading, lines: part, mm: part.length * 4.8 + 9 });
    }
  };
  if (!model.pdfHeader && !model.details.pdfLetterhead) {
    text(model.company.name, [model.company.address, model.company.contact, model.company.taxId ? `${model.customer.taxIdLabel}: ${model.company.taxId}` : ""].filter(Boolean).join("\n"));
  }
  if (!model.pdfHeader) text("To", [model.customer.name, model.customer.address, model.customer.phone, model.customer.taxId ? `${model.customer.taxIdLabel}: ${model.customer.taxId}` : ""].filter(Boolean).join("\n"));
  if (model.details.draftTaxNote) text("Tax estimate", "Tax and totals are estimates pending completion of tax details.");
  text("Site / project", model.details.siteLocation);
  text("Subject", model.details.subject);
  text("Introduction", model.details.introduction);
  text("Scope of work", model.details.scopeNotes);
  for (const [index, item] of model.lines.entries()) {
    const lines = quotationWrap([item.description, item.extraDesc].filter(Boolean).join("\n"), 91);
    for (let i = 0; i < lines.length; i += 10) {
      const part = lines.slice(i, i + 10);
      const numericLines = i ? 1 : Math.max(quotationWrap(String(item.quantity), 12).length, quotationWrap(item.unit || "", 14).length, quotationWrap(model.rateFmt(item.unitPrice), 23).length, quotationWrap(model.fmt(item.amount), 26).length);
      add({ kind: "item", index, first: !i, lines: part, mm: Math.max(part.length, numericLines) * 4.8 + 5.4 });
    }
  }
  // Long terms flow before the final summary, so saved totals appear once, on the final page.
  for (const term of model.terms) text(term.label, term.text);
  if (model.preparedBy) text("Prepared by", model.preparedBy);
  const totalsMm = model.totals.reduce((height, row) => height + Math.max(quotationWrap(row.label, 95).length, quotationWrap(model.fmt(row.value), 40).length) * 4.8 + 2.2, 0) + quotationWrap(model.words, 175).length * 4.8 + 10;
  const signMm = model.signature.company || model.signature.customer ? 26 : 0;
  const last = pages[pages.length - 1];
  if (last.usedMm + totalsMm + signMm > capacity() && last.blocks.length) pages.push({ blocks: [], usedMm: 0 });
  add({ kind: "totals", mm: totalsMm });
  if (signMm) add({ kind: "signature", mm: signMm });
  return pages;
}
