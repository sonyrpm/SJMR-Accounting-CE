/**
 * Fix 830: the Excel template for the party import. One workbook: the list sheet (headings only, so no example row is ever
 * imported by mistake), an Instructions sheet with an example, and a Lists sheet the place column picks from.
 */
import type { ImportField, PartySide } from "./party-import.ts";

export type TemplateField = { key: ImportField; label: string; required?: boolean };

const RULE: Partial<Record<ImportField, string>> = {
  name: "Required. Used for the duplicate and spelling check.",
  code: "Leave empty and SJMR gives the next code. A code already used is checked as the same party.",
  phone: "Digits, spaces, + and - only.",
  phone2: "Digits, spaces, + and - only. An extra number goes here when Phone is used.",
  mobile: "Digits, spaces, + and - only.",
  fax: "Digits, spaces, + and - only.",
  whatsapp: "With the country code, or starting 0.",
  email: "Like name@domain.com.",
  place: "Pick from the list.",
  trn: "Checked like on the customer screen. Same number as a saved party = already in the books.",
  terms_days: "Whole days, 0 to 999.",
  credit_limit: "Zero or more. Empty = no limit.",
  opening_balance: "Amount at the opening date. Customer: what they owe you. Supplier: what you owe. Minus = the other way.",
};

const EXAMPLE: Partial<Record<ImportField, string>> = {
  name: "Example Trading LLC", phone: "06 700 0000", phone2: "050 000 0000", mobile: "055 000 0000", fax: "06 700 0001", whatsapp: "971500000000", email: "info@example.com",
  address: "Shop 4, Industrial Area 2", city: "Al Jurf", po_box: "1234", contact_person: "Rashid", terms_days: "30", credit_limit: "10000", opening_balance: "2500", notes: "Pays by cheque",
};

const TEXT_FIELDS = new Set<ImportField>(["code", "phone", "phone2", "mobile", "fax", "whatsapp", "trn", "po_box"]);

export function templateFileName(side: PartySide): string {
  return side === "customer" ? "SJMR customer import template.xlsx" : "SJMR supplier import template.xlsx";
}

export async function buildPartyTemplate(side: PartySide, fields: TemplateField[], places: string[]): Promise<Uint8Array> {
  const ExcelJS = (await import("exceljs")).default;
  const book = new ExcelJS.Workbook();
  const sheetName = side === "customer" ? "Customers" : "Suppliers";
  const sheet = book.addWorksheet(sheetName, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = fields.map((f) => ({ header: f.required ? `${f.label} *` : f.label, key: f.key, width: Math.max(14, f.label.length + 4) }));
  const head = sheet.getRow(1);
  head.font = { bold: true };
  fields.forEach((f, i) => {
    const cell = head.getCell(i + 1);
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: f.required ? "FF1D4ED8" : "FFDCE6FA" } };
    if (f.required) cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    if (TEXT_FIELDS.has(f.key)) sheet.getColumn(i + 1).numFmt = "@";
  });
  const placeAt = fields.findIndex((f) => f.key === "place");
  if (places.length) {
    const lists = book.addWorksheet("Lists");
    lists.getCell("A1").value = placeAt >= 0 ? fields[placeAt].label : "Places";
    lists.getCell("A1").font = { bold: true };
    places.forEach((p, i) => { lists.getCell(`A${i + 2}`).value = p; });
    lists.getColumn(1).width = 28;
    if (placeAt >= 0) {
      const col = sheet.getColumn(placeAt + 1).letter;
      for (let r = 2; r <= 5001; r++) {
        sheet.getCell(`${col}${r}`).dataValidation = { type: "list", allowBlank: true, formulae: [`Lists!$A$2:$A$${places.length + 1}`] };
      }
    }
  }
  const help = book.addWorksheet("Instructions");
  help.columns = [{ header: "Column", key: "c", width: 26 }, { header: "Needed", key: "n", width: 12 }, { header: "Rule", key: "r", width: 70 }, { header: "Example", key: "e", width: 26 }];
  help.getRow(1).font = { bold: true };
  for (const f of fields) help.addRow({ c: f.label, n: f.required ? "Required" : "Optional", r: RULE[f.key] || "Any text.", e: f.key === "place" ? places[0] || "" : EXAMPLE[f.key] || "" });
  help.addRow({});
  help.addRow({ c: `Type the ${side === "customer" ? "customers" : "suppliers"} on the ${sheetName} sheet, one per row, from row 2.` });
  help.addRow({ c: "A party already in the books is not added again; only its empty contact fields are filled. Close spellings ask you first." });
  const buf = await book.xlsx.writeBuffer();
  return buf instanceof Uint8Array ? buf : new Uint8Array(buf as ArrayBuffer);
}
