import { quotationOfficeImages } from "./quotation-office-images.ts";
import type { QuotationExportModel } from "./quotation-export-model.ts";

/** Genuine Word paragraphs and tables, ready for preprinted letterhead. */
export async function quotationDocx(model: QuotationExportModel): Promise<Uint8Array> {
  const { Document, Packer, Paragraph, TextRun, ImageRun, Table, TableRow, TableCell, WidthType, AlignmentType, BorderStyle } = await import("docx");
  const paragraph = (text: string, bold = false, size = 20) => new Paragraph({
    spacing: { after: 100, line: 270 },
    children: text.replace(/\r\n?/g, "\n").split("\n").map((line, i) => new TextRun({ text: line, break: i ? 1 : undefined, bold, size, color: bold ? "0B777A" : "25323D", font: "Arial" })),
  });
  const cell = (text: string, width: number, bold = false, right = false) => new TableCell({
    width: { size: width, type: WidthType.DXA },
    shading: bold ? { fill: "E8F3F3" } : undefined,
    margins: { top: 100, bottom: 100, left: 110, right: 110 },
    children: [new Paragraph({ alignment: right ? AlignmentType.RIGHT : AlignmentType.LEFT, spacing: { after: 80 }, children: text.split("\n").map((part, i) => new TextRun({ text: part, break: i ? 1 : undefined, bold, size: 19, font: "Arial" })) })],
  });
  const children: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [
    paragraph("QUOTATION", true, 32), paragraph(`${model.no} · ${model.dateText}${model.validUntil ? ` · Valid until ${model.validUntilText}` : ""}`),
    ...(model.customer.name ? [paragraph(`To: ${model.customer.name}`, true)] : []),
  ];
  if (model.details.draftTaxNote) children.push(paragraph("Tax and totals are estimates pending completion of tax details."));
  if (model.customer.address) children.push(paragraph(model.customer.address));
  if (model.customer.phone) children.push(paragraph(model.customer.phone));
  if (model.customer.taxId) children.push(paragraph(`${model.customer.taxIdLabel}: ${model.customer.taxId}`));
  for (const [label, text] of [["Site / project", model.details.siteLocation], ["Subject", model.details.subject], ["Introduction", model.details.introduction], ["Scope of work", model.details.scopeNotes]]) {
    if (text.trim()) children.push(paragraph(label, true), paragraph(text));
  }
  children.push(paragraph(`All amounts in ${model.currency}`));
  const widths = [650, 5050, 650, 750, 1400, 1500];
  const rows = [new TableRow({ tableHeader: true, children: ["No.", "Description / specification", "Qty", "Unit", "Rate", "Amount"].map((s, i) => cell(s, widths[i], true)) })];
  for (const [index, item] of model.lines.entries()) rows.push(new TableRow({
    // Word may split a very long specification across pages; short rows stay together.
    cantSplit: [item.description, item.extraDesc].join("\n").length < 1200,
    children: [String(index + 1), [item.description, item.extraDesc].filter(Boolean).join("\n"), String(item.quantity), item.unit || "", model.rateFmt(item.unitPrice), model.fmt(item.amount)].map((s, i) => cell(s, widths[i], false, [2, 4, 5].includes(i))),
  }));
  children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, columnWidths: widths, rows }));
  for (const term of model.terms) children.push(paragraph(term.label, true), paragraph(term.text));
  const closing: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: model.totals.map((t) => new TableRow({ cantSplit: true, children: [cell(t.label, 7500, true), cell(model.fmt(t.value), 2500, true, true)] })) }), paragraph(model.words)];
  const marks = quotationOfficeImages(model);
  if (marks.length) closing.push(new Paragraph({ children: marks.map(mark => new ImageRun({ type: mark.type, data: mark.data, transformation: { width: mark.width, height: mark.height } })) }));
  if (model.preparedBy) closing.push(paragraph(`Prepared by: ${model.preparedBy}`));
  if (model.signature.company) closing.push(paragraph(`\n${model.signature.companyText}`));
  if (model.signature.customer) closing.push(paragraph(`\n${model.signature.customerText}`));
  const noBorder = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
  // Keep the summary, words and sign-off together; avoid a signature-only last page.
  children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, borders: { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder }, rows: [new TableRow({ cantSplit: true, children: [new TableCell({ borders: { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder }, children: closing })] })] }));
  const document = new Document({
    // No Header / Footer parts and no issuer identity, logo, address or internal notes.
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 936, left: 680, right: 680, header: 0, footer: 0 } } }, children }],
  });
  return new Uint8Array(await Packer.toArrayBuffer(document));
}
