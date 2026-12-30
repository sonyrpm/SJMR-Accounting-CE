import { quotationOfficeImages } from "./quotation-office-images.ts";
import type { QuotationExportModel } from "./quotation-export-model.ts";
import { quotationWrap } from "./quotation-pages.ts";

/** Native editable cells; no company header, footer, formulas, external links or internal notes. */
export async function quotationXlsx(model: QuotationExportModel): Promise<Uint8Array> {
  const ExcelJS = (await import("exceljs")).default;
  const book = new ExcelJS.Workbook();
  const ws = book.addWorksheet("Quotation", { pageSetup: { paperSize: 9, orientation: "portrait", fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.45, right: 0.45, top: 1, bottom: 0.65, header: 0, footer: 0 } } });
  ws.columns = [{ width: 5 }, { width: 47 }, { width: 8 }, { width: 8 }, { width: 15 }, { width: 17 }];
  const numberFmt = `#,##0${model.decimals ? "." + "0".repeat(model.decimals) : ""}`;
  const rateFmt = `#,##0.${"0".repeat(model.decimals)}${"#".repeat(Math.max(0, 4 - model.decimals))}`;
  const wide = (text: string, bold = false, size = 10) => {
    // Excel limits a row to 409 points: distribute long paragraphs over native rows.
    const lines = quotationWrap(text, 170);
    for (let i = 0; i < lines.length; i += 20) {
      const part = lines.slice(i, i + 20);
      const row = ws.addRow([part.join("\n")]);
      ws.mergeCells(row.number, 1, row.number, 6);
      row.height = Math.max(17, part.length * 14 + 6);
      row.font = { name: "Arial", size, bold };
      row.alignment = { wrapText: true, vertical: "top" };
    }
  };
  wide("QUOTATION", true, 17);
  wide(`${model.no} · ${model.dateText}${model.validUntil ? ` · Valid until ${model.validUntilText}` : ""}`);
  if (model.customer.name) wide(`To: ${model.customer.name}`, true);
  if (model.details.draftTaxNote) wide("Tax and totals are estimates pending completion of tax details.");
  if (model.customer.address) wide(model.customer.address);
  if (model.customer.phone) wide(model.customer.phone);
  if (model.customer.taxId) wide(`${model.customer.taxIdLabel}: ${model.customer.taxId}`);
  for (const [label, text] of [["Site / project", model.details.siteLocation], ["Subject", model.details.subject], ["Introduction", model.details.introduction], ["Scope of work", model.details.scopeNotes]]) {
    if (text.trim()) { wide(label, true); wide(text); }
  }
  wide(`All amounts in ${model.currency}`);
  const head = ws.addRow(["No.", "Description / specification", "Qty", "Unit", "Rate", "Amount"]);
  head.font = { name: "Arial", bold: true, color: { argb: "FF25323D" }, size: 10 };
  head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8F3F3" } };
  head.height = 25;
  // The narrative can be taller than the window; freeze only the data sheet header below.
  ws.views = [{ state: "normal" }];
  // Repeating only the table header avoids printing the letterhead content on continuation pages.
  ws.pageSetup.printTitlesRow = `${head.number}:${head.number}`;
  for (const [index, item] of model.lines.entries()) {
    const text = [item.description, item.extraDesc].filter(Boolean).join("\n");
    const lines = quotationWrap(text, 91);
    for (let i = 0; i < lines.length; i += 20) {
      const part = lines.slice(i, i + 20);
      const row = ws.addRow(i ? ["", part.join("\n"), "", "", "", ""] : [index + 1, part.join("\n"), item.quantity, item.unit || "", item.unitPrice, item.amount]);
      row.font = { name: "Arial", size: 10 };
      row.alignment = { vertical: "top", wrapText: true };
      row.height = Math.max(25, part.length * 14 + 6);
      row.getCell(5).numFmt = rateFmt;
      for (const col of [3,5,6]) row.getCell(col).alignment = { horizontal: "right", vertical: "top", wrapText: true };
      if (index % 2 === 1) row.fill = {type: "pattern", pattern: "solid", fgColor: {argb: "FFF5F8F8"}};
      row.getCell(6).numFmt = numberFmt;
    }
  }
  for (const term of model.terms) { wide(term.label, true); wide(term.text); }
  for (const total of model.totals) {
    const row = ws.addRow([total.label, "", "", "", "", total.value]);
    ws.mergeCells(row.number, 1, row.number, 5);
    row.height = total.grand ? 28 : 21;
    row.font = { name: "Arial", bold: true, size: total.grand ? 12 : 10 };
    row.getCell(6).numFmt = numberFmt;
    row.getCell(6).alignment = { horizontal: "right" };
    if (total.grand) row.fill = {type: "pattern", pattern: "solid", fgColor: {argb: "FFE8F3F3"}};
  }
  wide(model.words);
  if (model.preparedBy) wide(`Prepared by: ${model.preparedBy}`);
  if (model.signature.company) wide(`\n${model.signature.companyText}`);
  if (model.signature.customer) wide(`\n${model.signature.customerText}`);
  const marks = quotationOfficeImages(model);
  if (marks.length) {
    const row = ws.addRow([""]); row.height = 54;
    marks.forEach((mark, index) => {
      const id = book.addImage({ base64: btoa(Array.from(mark.data, byte => String.fromCharCode(byte)).join("")), extension: mark.type === "png" ? "png" : "jpeg" });
      ws.addImage(id, { tl: { col: index * 2, row: row.number - 1 }, ext: { width: mark.width, height: mark.height }, editAs: "oneCell" });
    });
  }
  ws.pageSetup.printArea = `A1:F${ws.rowCount}`;
  const items = book.addWorksheet("Items", { views: [{ state: "frozen", ySplit: 1 }], pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.45, right: 0.45, top: 1, bottom: 0.65, header: 0, footer: 0 } } });
  items.columns = [{ header: "No.", width: 6 }, { header: "Description", width: 45 }, { header: "Specifications", width: 70 }, { header: "Qty", width: 12 }, { header: "Unit", width: 12 }, { header: `Rate (${model.currency})`, width: 20 }, { header: `Amount (${model.currency})`, width: 20 }, { header: "Tax rate (%)", width: 15 }, { header: `Tax (${model.currency})`, width: 20 }];
  for (const [index, item] of model.lines.entries()) {
    // Native cell strings are literal, including text beginning with =, +, - or @.
    if (item.description.length > 32767 || (item.extraDesc || "").length > 32767) throw new Error("An item exceeds Excel's 32,767-character cell limit. Use Word or shorten the specification.");
    const row = items.addRow([index + 1, item.description, item.extraDesc || "", item.quantity, item.unit || "", item.unitPrice, item.amount, item.vatRate ?? "", item.vatAmount]);
    row.alignment = { wrapText: true, vertical: "top" };
    row.getCell(6).numFmt = rateFmt;
    for (const col of [7, 9]) row.getCell(col).numFmt = numberFmt;
  }
  items.getRow(1).font = { bold: true };
  items.autoFilter = `A1:I${items.rowCount}`;
  items.pageSetup.printArea = `A1:I${items.rowCount}`;
  items.pageSetup.printTitlesRow = "1:1";
  const buffer = await book.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}
