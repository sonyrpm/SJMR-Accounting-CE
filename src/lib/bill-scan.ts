export type BillScanLine = { description: string; quantity: string; rate: string; amount: string };
export type BillScanDraft = { vendor: string; reference: string; date: string; total: string; tax: string; lines: BillScanLine[] };
export type BillScanPage = { text: string; rawText?: string; pageCount?: number };
export function scanNumber(value: string): string {
  const v = value.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632)).replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 1776)).replace(/٬/g, ",").replace(/٫/g, ".").trim();
  const n = v.replace(/^(?:AED|INR|USD|EUR|Rs\.?|د\.إ|₹|\$)\s*/i, "").replace(/\s*(?:AED|INR|USD|EUR)$/i, "");
  return /^\d+(?:,\d{3})*(?:\.\d+)?$/.test(n) && Number.isFinite(Number(n.replace(/,/g, ""))) ? n.replace(/,/g, "") : "";
}
export function dateValue(value: string) {
  value = value.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632)).replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 1776));
  const named = /\b(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(\d{2}|\d{4})\b/.exec(value);
  if (named) {
    const months = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
    const month = months.findIndex(m => named[2].toLowerCase() === m || named[2].toLowerCase() === m.slice(0, 3));
    if (month >= 0) value = `${named[1]}/${month + 1}/${named[3].length === 2 ? "20" : ""}${named[3]}`;
  }
  const m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(value) || /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/.exec(value)?.map((v, i, a) => i === 1 ? a[3] : i === 3 ? a[1] : v);
  if (!m) return "";
  const iso = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  const d = new Date(iso + "T12:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : "";
}
/** Suggestions only. Unrecognised/ambiguous layouts remain editable; never infer a tax rate or ledger. */
export function parseBillScan(text: string): BillScanDraft {
  const draft: BillScanDraft = { vendor: "", reference: "", date: "", total: "", tax: "", lines: [] };
  const rows = text.split(/\r?\n/).map(s => s.replace(/\*\*/g, "").trim()).filter(Boolean);
  let columns: string[] = [];
  for (const row of rows) {
    const label = row.replace(/^\|\s*/, "").replace(/\s*\|$/, "").replace(/\s*\|\s*/g, ": ");
    const take = (re: RegExp) => re.exec(label)?.[1]?.trim() || "";
    draft.vendor ||= take(/^(?:supplier|vendor|seller)(?:\s+name)?\s*[:：]\s*(.+)$/i);
    draft.reference ||= take(/^(?:(?:tax\s+)?invoice|bill|receipt)\s*(?:number|no\.?|#)\s*[:：]?\s*([^:|]+)$/i);
    draft.date ||= dateValue(take(/^(?:(?:invoice|bill|receipt)\s+)?date\s*[:：]?\s*(.+)$/i));
    const total = take(/^(?:grand\s+total|invoice\s+total|total\s+(?:amount|payable)|net\s+payable|total|الإجمالي)\s*[:：]?\s*(.+)$/i);
    if (total) draft.total = scanNumber(total) || draft.total;
    const tax = take(/^(?:(?:total\s+)?(?:tax|vat|gst)(?:\s+amount)?)\s*[:：]?\s*(.+)$/i);
    if (tax) draft.tax = scanNumber(tax) || draft.tax;
    if (!row.startsWith("|")) { columns = []; continue; }
    const cells = row.replace(/^\||\|$/g, "").split("|").map(c => c.trim());
    const headings = cells.map(c => c.split("/")[0].replace(/\([^)]*\)/g, "").trim());
    if (cells.every(c => /^[-: ]*$/.test(c))) continue;
    if (headings.some(c => /^(?:description|item(?:\s+description)?|particulars|details|الوصف)$/i.test(c))) { columns = headings.map(c => c.toLowerCase()); continue; }
    if (!columns.length) continue;
    const at = (re: RegExp) => { const i = columns.findIndex(c => re.test(c)); return i < 0 ? "" : cells[i] || ""; };
    const description = at(/^(?:description|item(?:\s+description)?|particulars|details|الوصف)$/i);
    if (!description || /^(?:sub\s*total|total|vat|gst|tax|discount|round)/i.test(description)) continue;
    const quantity = scanNumber(at(/^(?:qty\.?|quantity|الكمية)$/i)), rate = scanNumber(at(/^(?:rate|unit\s+price|price|السعر)$/i));
    const amount = scanNumber(at(/^(?:amount|net\s+amount|line\s+total|value|المبلغ)$/i));
    if (draft.lines.length < 100) draft.lines.push({ description: description.slice(0, 500), quantity, rate, amount });
  }
  return draft;
}
export const scanName = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export function uniqueScanMatch<T extends { name: string }>(rows: T[], value: string): T | undefined {
  const key = scanName(value), found = key ? rows.filter(r => scanName(r.name) === key) : [];
  return found.length === 1 ? found[0] : undefined;
}
export function scanTokens(value: string): string[] {
  return value.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}.]+/u).map(part => part.replace(/^\.+|\.+$/g, "")).filter(part => part.length >= 3 || /^\d/.test(part));
}
/** Match a scanned bill line to one inventory item. Exact name, then exact code, then the one item whose name or purchase text is fully contained in the bill line. */
export function matchScanItem<T extends { name: string; code?: string | null; purchase_description?: string | null }>(rows: T[], value: string): T | undefined {
  const exact = uniqueScanMatch(rows, value);
  if (exact) return exact;
  const key = scanName(value);
  if (!key) return undefined;
  const byCode = rows.filter(row => row.code && scanName(row.code) === key);
  if (byCode.length === 1) return byCode[0];
  const byPurchase = rows.filter(row => row.purchase_description && scanName(row.purchase_description) === key);
  if (byPurchase.length === 1 && byCode.length === 0) return byPurchase[0];
  if (byCode.length > 1 || byPurchase.length > 1) return undefined;
  const bill = new Set(scanTokens(value));
  const codeHit = rows.filter(row => {
    const code = scanName(row.code || "");
    const tokens = scanTokens(row.code || "");
    return code.length >= 4 && tokens.length > 0 && tokens.every(token => bill.has(token));
  });
  if (codeHit.length === 1) return codeHit[0];
  let best: T[] = [], score = 0;
  for (const row of rows) {
    for (const label of [row.name, row.purchase_description || ""]) {
      const tokens = scanTokens(label);
      if (!tokens.length || !tokens.every(token => bill.has(token))) continue;
      if (tokens.length < 2 && tokens[0].length < 8) continue;
      if (tokens.length > score) { score = tokens.length; best = [row]; }
      else if (tokens.length === score && !best.includes(row)) best.push(row);
    }
  }
  return best.length === 1 ? best[0] : undefined;
}
