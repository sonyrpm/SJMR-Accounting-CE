import { dateValue, parseBillScan, scanName, scanNumber, type BillScanDraft, type BillScanLine, type BillScanPage } from "./bill-scan";

export const TEMPLATE_FIELDS = ["reference", "date", "total", "tax", "description", "quantity", "rate", "amount"] as const;
export type TemplateField = typeof TEMPLATE_FIELDS[number];
export type BillScanTemplate = { id: string; name: string; supplier: string; match: string; labels: Record<TemplateField, string> };
const labels: BillScanTemplate["labels"] = {
  reference: "Invoice No.|Invoice No|Invoice Number|Inv No.|Invoice#|Invoice|Bill No|Receipt No",
  date: "Invoice Date|Dated|Date", total: "Invoice Total|Grand Total|Total Amount|Total", tax: "Total Tax|Tax Amount|VAT Amount|Value Added Tax|VAT|Tax",
  description: "Description of Goods|Item & Description|Description|Particulars|Item", quantity: "Quantity|Qty",
  rate: "Unit Price|Rate|Price", amount: "Amount|Subtotal|Value",
};
const preset = (id: string, name: string, supplier: string, match: string, changes: Partial<BillScanTemplate["labels"]> = {}): BillScanTemplate => ({ id, name, supplier, match, labels: { ...labels, ...changes } });
/** Starting labels for a template this company chooses to save. Not listed until saved, and never shared with another company. */
export const GENERIC_SCAN_TEMPLATE: BillScanTemplate = preset("generic", "New supplier template", "Supplier on the bill", "Supplier on the bill");
export const BILL_SCAN_TEMPLATES: BillScanTemplate[] = [];

/** Configuration only: literal labels, never executable expressions or OCR training data. */
export function validateBillScanTemplates(value: unknown): BillScanTemplate[] {
  if (!Array.isArray(value) || value.length > 30) throw new Error("Save no more than 30 bill templates.");
  const ids = new Set<string>();
  return value.map(t => {
    if (!t || typeof t !== "object") throw new Error("Invalid bill template.");
    for (const key of ["id", "name", "supplier", "match"] as const) if (typeof t[key] !== "string" || !t[key].trim() || t[key].length > (key === "id" ? 80 : 200)) throw new Error("Give each template a name, supplier and matching supplier text.");
    if (!/^[a-zA-Z0-9_-]+$/.test(t.id) || ids.has(t.id)) throw new Error("Bill template IDs must be unique.");
    ids.add(t.id);
    const mapped = {} as BillScanTemplate["labels"];
    for (const key of TEMPLATE_FIELDS) {
      if (typeof t.labels?.[key] !== "string" || t.labels[key].length > 500 || t.labels[key].split("|").length > 20) throw new Error("Each label list accepts up to 20 alternatives, separated by |.");
      mapped[key] = t.labels[key].trim();
    }
    return { id: t.id, name: t.name.trim(), supplier: t.supplier.trim(), match: t.match.trim(), labels: mapped };
  });
}
export function savedBillScanTemplates(value: string): BillScanTemplate[] {
  return validateBillScanTemplates(JSON.parse(value || "[]"));
}
export function allBillScanTemplates(saved: BillScanTemplate[] = []) {
  const map = new Map<string, BillScanTemplate>();
  for (const t of saved) map.set(t.id, t);
  return [...map.values()];
}
const clean = (s: string) => s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\*\*/g, "").replace(/<br\s*\/?\s*>/gi, " ").trim();
const cellsOf = (s: string) => s.includes("|") ? s.replace(/^\||\|$/g, "").split("|").map(clean) : s.split(/\t+| {2,}/).map(clean);
const alternatives = (s: string) => s.split("|").map(clean).filter(Boolean);
function afterLabel(cell: string, label: string) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*").replace(/\\\./g, "\\.?");
  return new RegExp(`^${escaped}(?=\\s|[:：#]|$)\\s*[:：#]?\\s*(.*)$`, "i").exec(cell)?.[1];
}
function numberValue(value: string, unit = false) {
  const v = clean(value).replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632)).replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 1776)).replace(/٬/g, ",").replace(/٫/g, ".");
  const direct = scanNumber(v);
  if (direct) return direct;
  if (!unit) return "";
  const match = /^(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:\/\s*)?[\p{L}.]+$/u.exec(v);
  return match ? scanNumber(match[1]) : "";
}
function headingKind(cell: string, template: BillScanTemplate): TemplateField | "" {
  const name = scanName(cell.replace(/\([^)]*\)/g, "").split("/")[0]);
  return (["description", "quantity", "rate", "amount"] as const).find(key => alternatives(template.labels[key]).some(l => scanName(l) === name)) || "";
}
function header(cells: string[], template: BillScanTemplate) {
  const kinds = cells.map(c => headingKind(c, template));
  return kinds.includes("description") && (kinds.includes("quantity") || kinds.includes("rate")) ? kinds : [];
}
function itemish(cells: string[]) {
  return cells.some(c => /\b\d+(?:,\d{3})*(?:\.\d+)?\s*(?:pcs|pc|nos|kg|bag|pkt|box|set|mtr|ltr)\b/i.test(c));
}
function metadata(rows: string[][], template: BillScanTemplate, field: "reference" | "date" | "total" | "tax") {
  for (const label of alternatives(template.labels[field])) {
    const values: {value:string; invoiceDate:boolean}[] = [];
    for (const [r, cells] of rows.entries()) for (const [c, cell] of cells.entries()) {
      let value = afterLabel(cell, label);
      if (value === undefined) continue;
      if ((field === "tax" || field === "total") && itemish(cells)) continue;
      if (field === "reference" && /^(?:date|total|address|amount|due)\b/i.test(value)) continue;
      // Labelled percentages are reference text, not amounts to calculate from.
      if (field === "tax") value = value.replace(/^\(?\d+(?:\.\d+)?\s*%\)?\s*[:：]?\s*/, "");
      let candidates = [value];
      if (!value) {
        const right = cells.slice(c + 1).find(Boolean) || "";
        const below = rows[r + 1]?.[c] || "";
        const belowIsItem = (field === "tax" || field === "total") && itemish(rows[r + 1] || []);
        const looksLabel = (s: string) => TEMPLATE_FIELDS.some(k => alternatives(template.labels[k]).some(l => afterLabel(s, l) !== undefined));
        candidates = [right && !looksLabel(right) ? right : "", !belowIsItem && below && !looksLabel(below) && !header(rows[r + 1] || [], template).length ? below : ""];
      }
      const parsed = candidates.map(v => field === "date" ? dateValue(v) : field === "reference" ? (/^[\p{L}\p{N}][\p{L}\p{N}/_.-]{1,99}$/u.test(v) ? v : "") : numberValue(v)).find(Boolean);
      if (parsed) values.push({ value: parsed, invoiceDate: field === "date" && cells.some(c => alternatives(template.labels.reference).some(l => afterLabel(c, l) !== undefined && !/date/i.test(c))) });
    }
    const chosen = values.some(v => v.invoiceDate) ? values.filter(v => v.invoiceDate) : values;
    const unique = new Set(chosen.map(v => field === "total" || field === "tax" ? String(Number(v.value)) : v.value));
    if (unique.size > 1) return { value: "", ambiguous: true };
    if (chosen.length) return { value: chosen[0].value, ambiguous: false };
  }
  return { value: "", ambiguous: false };
}
function itemLines(rows: string[][], template: BillScanTemplate): BillScanLine[] {
  const lines: BillScanLine[] = []; let columns: (TemplateField | "")[] = [];
  for (const cells of rows) {
    const found = header(cells, template);
    if (found.length) { columns = found; continue; }
    if (!columns.length || cells.every(c => /^[-: ]*$/.test(c))) continue;
    if (cells.length !== columns.length) continue;
    const at = (kind: TemplateField) => cells[columns.indexOf(kind)] || "";
    const description = at("description");
    if (/^(?:sub\s*total|total|grand\s+total|net\s+total|invoice\s+total|vat\b|tax\b|payment\b|bank\b|amount\s+chargeable)/i.test(cells.filter(Boolean).join(" "))) { columns = []; continue; }
    const quantity = numberValue(at("quantity"), true), rate = numberValue(at("rate"), true), amount = numberValue(at("amount"));
    if (!description) continue;
    if (!quantity && !rate && !amount) {
      if (lines.length && cells.every((c, i) => !c || columns[i] === "description")) lines[lines.length - 1].description = (lines[lines.length - 1].description + " " + description).slice(0, 500);
      continue;
    }
    if (lines.length < 100) lines.push({ description: description.slice(0, 500), quantity, rate, amount });
  }
  return lines;
}

const DATE_LABEL = /^(?:invoice\s+date|dated|due\s+date|delivery\s+date|po\s+date|bill\s+date)$/i;
const REF_LABEL = /^(?:invoice\s*(?:no\.?|number|#)|inv\.?\s*no\.?|bill\s*(?:no\.?|number)|receipt\s*no\.?)$/i;
const MONEY_LABEL = /^(?:sub\s*total|taxable\s+value|grand\s+total|invoice\s+total|net\s+total|total\s+amount|value\s+added\s+tax(?:\s*\d+(?:\.\d+)?\s*%)?|vat\s*(?:@|\()?\s*\d+(?:\.\d+)?\s*%|standard\s+rate(?:\s*\(\d+(?:\.\d+)?%\))?|total)$/i;
function bareLabel(line: string): { kind: "date" | "ref" | "money"; label: string } | null {
  const stripped = line.trim().replace(/\s*(?:€|AED|INR|Rs\.?)\s*$/i, "").trim();
  const kind = DATE_LABEL.test(stripped) ? "date" : REF_LABEL.test(stripped) ? "ref" : MONEY_LABEL.test(stripped) ? "money" : "";
  return kind ? { kind, label: stripped } : null;
}
function moneyToken(line: string) {
  const m = /(?<![\p{L}\p{N}])(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\.\d+)(?:\s*(?:AED|INR)|(?:\s*\/\s*[\p{L}.]+))?/iu.exec(line);
  return m ? numberValue(m[0], true) : "";
}
function valueKind(line: string): "date" | "ref" | "money" | "" {
  const v = line.trim();
  if (bareLabel(v)) return "";
  if (dateValue(v)) return "date";
  if (/^(?:(?:AED|INR|Rs\.?|€)\s*)?\d{1,3}(?:,\d{3})*(?:\.\d+)?(?:\s*(?:AED|INR|€))?$/i.test(v) && numberValue(v)) return "money";
  if (/\d/.test(v) && /^[\p{L}\p{N}][\p{L}\p{N}/_.-]{2,40}$/u.test(v)) return "ref";
  return "";
}
function stitchPipes(text: string) {
  const lines = text.split(/\r?\n/), out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    while (line.includes("|") && !/\|\s*$/.test(line) && i + 1 < lines.length && lines[i + 1].includes("|")) line = `${line.replace(/\s*$/, " ")}${lines[++i].replace(/^\s*/, "")}`;
    out.push(line);
  }
  return out;
}
/** Put a value that OCR printed under its label back on that label's line, without touching markdown rows. */
function normalizeBillText(text: string) {
  const out: string[] = [];
  const pending: { kind: "date" | "ref" | "money"; label: string }[] = [];
  const flush = () => { for (const p of pending) out.push(p.label); pending.length = 0; };
  for (const raw of stitchPipes(text)) {
    const line = raw.trim();
    if (!line) { out.push(raw); continue; }
    if (line.includes("|")) { flush(); out.push(raw); continue; }
    const bare = bareLabel(line), kind = valueKind(line);
    if (bare && !kind) { pending.push(bare); continue; }
    if (pending.length && kind) {
      const idx = pending.findIndex(p => p.kind === kind);
      if (idx >= 0) { const p = pending.splice(idx, 1)[0]; out.push(`${p.label} ${line}`); continue; }
    }
    if (itemish([line]) || (line.length > 18 && /[\p{L}]{3}/u.test(line) && !bare)) flush();
    out.push(raw);
  }
  flush();
  return out.join("\n");
}
function looseLines(text: string): BillScanLine[] {
  const rows = text.split(/\r?\n/).map(clean).filter(line => line && !line.includes("|"));
  const stop = /^(?:description|quantity|qty|rate|unit\s*price|amount|vat|hs|code|country|of\s+origin|si|no\.?|part(?:\s*no\.?)?|per|price|invoice|dated|total|sub\s*total|inc\.?\s*vat.*)$/i;
  const lines: BillScanLine[] = [];
  rows.forEach((row, index) => {
    if (!itemish([row]) || lines.length >= 100) return;
    const description: string[] = [];
    for (let i = index - 1; i >= 0 && description.length < 4; i--) {
      const prev = rows[i];
      if (!prev || stop.test(prev) || bareLabel(prev) || itemish([prev]) || /^\d{1,3}$/.test(prev)) break;
      if (/[\p{L}]{3}/u.test(prev)) description.unshift(prev);
      else break;
    }
    const quantity = numberValue(row, true);
    let rate = "";
    const prices: string[] = [];
    for (let i = index + 1; i < rows.length && i <= index + 6; i++) {
      if (!rows[i]) break;
      const price = moneyToken(rows[i]);
      if (!price) continue;
      if (!rate) rate = price;
      prices.push(price);
    }
    if (!description.length || !quantity || !rate) return;
    const expected = Number(quantity) * Number(rate);
    const amount = prices.slice(1).sort((a, b) => Math.abs(Number(a) - expected) - Math.abs(Number(b) - expected))[0] || "";
    lines.push({ description: description.join(" ").slice(0, 500), quantity, rate, amount });
  });
  return lines;
}

export function recogniseBill(input: Array<string | BillScanPage>, selected = "auto", saved: BillScanTemplate[] = []) {
  const pages = input.map(p => typeof p === "string" ? p : p.rawText || p.text);
  const canonical = input.map(p => typeof p === "string" ? p : p.text);
  const collectedPages = input.reduce((n, p) => n + (typeof p !== "string" && Number.isInteger(p.pageCount) && p.pageCount! > 0 ? p.pageCount! : 1), 0);
  const source = pages.join("\n\n"), text = pages.map(normalizeBillText).join("\n\n"), templates = allBillScanTemplates(saved), name = scanName(source + "\n" + canonical.join("\n"));
  const matches = templates.filter(t => name.includes(scanName(t.match)));
  const template = selected === "auto" ? matches.length === 1 ? matches[0] : undefined : templates.find(t => t.id === selected);
  const warnings: string[] = [], draft: BillScanDraft = parseBillScan(canonical.map(normalizeBillText).join("\n\n"));
  const identities = canonical.map(p => parseBillScan(normalizeBillText(p)));
  for (const field of ["vendor", "reference", "date"] as const) {
    const values = new Set(identities.map(p => field === "vendor" ? scanName(p[field]) : p[field].trim().toLowerCase()).filter(Boolean));
    if (values.size > 1) warnings.push(`Conflicting ${field === "vendor" ? "supplier" : field} values were read. Collect pages from one bill only.`);
  }
  if (selected === "auto" && matches.length > 1) warnings.push("More than one supplier template matches. Select and verify the correct supplier template.");
  if (template && pages.some(page => !scanName(page).includes(scanName(template.match)) && templates.some(other => other.id !== template.id && scanName(other.match) !== scanName(template.match) && scanName(page).includes(scanName(other.match))))) warnings.push("A collected page matches another supplier. Remove that page and scan a single bill.");
  if (template) {
    draft.vendor = template.supplier;
    const rows = text.split(/\r?\n/).map(clean).filter(Boolean).map(cellsOf);
    for (const field of ["reference", "date", "total", "tax"] as const) {
      const found = metadata(rows, template, field);
      if (found.value || found.ambiguous) draft[field] = found.value;
      if (found.ambiguous) warnings.push(`Conflicting ${field} values were read. Check that every page belongs to the same bill and enter the correct value.`);
    }
    const mapped = itemLines(rows, template);
    const loose = mapped.length ? mapped : looseLines(text);
    if (loose.length) draft.lines = loose;
  }
  const counts = [...text.matchAll(/\bpage\s*(\d+)\s*(?:\/|of)\s*(\d+)/gi)].map(m => Number(m[2]));
  let expectedPages = Math.max(collectedPages, ...counts.filter(n => n <= 100));
  if (!counts.length && /\bcontinued\b/i.test(pages[pages.length - 1] || "")) expectedPages = Math.max(expectedPages, collectedPages + 1);
  if (expectedPages > collectedPages) warnings.push(`This bill needs more pages (${collectedPages} of at least ${expectedPages} collected). Add the remaining pages.`);
  const numbers = pages.flatMap(page => [...page.matchAll(/\bpage\s*(\d+)\s*(?:\/|of)\s*(\d+)/gi)].map(m => Number(m[1])));
  if (new Set(numbers).size !== numbers.length) warnings.push("A page number is repeated. Remove the duplicate page before filling this bill.");
  const conflict = warnings.some(w => w.startsWith("Conflicting reference") || w.startsWith("Conflicting supplier") || w.startsWith("Conflicting date") || w.startsWith("More than one") || w.startsWith("A collected page") || w.startsWith("A page number"));
  return { draft, templateId: template?.id || "auto", warnings, expectedPages, collectedPages, hasConflicts: conflict, complete: expectedPages <= collectedPages && !conflict };
}
