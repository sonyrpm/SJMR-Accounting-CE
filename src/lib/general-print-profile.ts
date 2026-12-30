/**
 * Fix 651: the print profile of a General company (Invoice Design card, saved in settings.general_print):
 *   dateFormat  how dates print on documents (31/12/2026, 12/31/2026, 2026-12-31 or 31 Dec 2026)
 *   regLabel / regNo   the company registration number (for example "Company reg. no" / "C-12345")
 *   legalNote   one legal line (for example "Prices in KES. Goods remain our property until paid.")
 *   isoOnTotal  the currency code beside the Total ("Total KES")
 * The registration number and the legal note print in the existing page footer line, which the page plan already counts, so no row
 * is pushed off the page. All empty / off = the documents print as before.
 *
 * The issue snapshot: an invoice or credit note keeps the language, tax name, tax number label and title it was first issued with,
 * so a reprint after the setup changes looks like the original.
 */
import { FOOTER_TEXT_MAX } from "./page-extras.ts";

export type GenDateFormat = "dmy" | "mdy" | "ymd" | "dmon";
export const GEN_DATE_FORMATS: { id: GenDateFormat; label: string }[] = [
  { id: "dmy", label: "31/12/2026" },
  { id: "mdy", label: "12/31/2026" },
  { id: "ymd", label: "2026-12-31" },
  { id: "dmon", label: "31 Dec 2026" },
];

export type GeneralPrintProfile = { dateFormat: GenDateFormat; regLabel: string; regNo: string; legalNote: string; isoOnTotal: boolean };
export const GENERAL_PRINT_DEFAULT: GeneralPrintProfile = { dateFormat: "dmy", regLabel: "", regNo: "", legalNote: "", isoOnTotal: false };

function clean(v: unknown, max: number): string {
  let out = "";
  for (const ch of String(v ?? "")) if (ch.charCodeAt(0) >= 32) out += ch;
  return out.trim().slice(0, max);
}

export function parseGeneralPrint(raw: unknown): GeneralPrintProfile {
  let r: Record<string, unknown> = {};
  try {
    const v = typeof raw === "string" ? JSON.parse(raw || "{}") : raw;
    if (v && typeof v === "object" && !Array.isArray(v)) r = v as Record<string, unknown>;
  } catch {
    r = {};
  }
  const fmt = GEN_DATE_FORMATS.some((f) => f.id === r.dateFormat) ? (r.dateFormat as GenDateFormat) : "dmy";
  return { dateFormat: fmt, regLabel: clean(r.regLabel, 30), regNo: clean(r.regNo, 40), legalNote: clean(r.legalNote, 100), isoOnTotal: r.isoOnTotal === true };
}

/** Problems of a profile typed in the card (empty list = it can be saved). */
export function generalPrintProblems(raw: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (raw.dateFormat != null && !GEN_DATE_FORMATS.some((f) => f.id === raw.dateFormat)) out.push("Choose a date format from the list.");
  if (String(raw.regNo ?? "").trim() && !String(raw.regLabel ?? "").trim()) out.push("Give the registration number a name (for example Company reg. no).");
  if (String(raw.regNo ?? "").length > 40) out.push("The registration number can have up to 40 characters.");
  if (String(raw.legalNote ?? "").length > 100) out.push("The legal note can have up to 100 characters.");
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A date as the profile wants it; anything that is not a yyyy-mm-dd date is returned as it came. */
export function formatGenDate(value: string | null | undefined, fmt: GenDateFormat): string {
  if (!value) return "";
  const raw = String(value).slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return String(value);
  const [, y, mo, d] = m;
  if (fmt === "mdy") return `${mo}/${d}/${y}`;
  if (fmt === "ymd") return `${y}-${mo}-${d}`;
  if (fmt === "dmon") return `${d} ${MONTHS[Number(mo) - 1] || mo} ${y}`;
  return `${d}/${mo}/${y}`;
}

/** The text the profile adds to the footer line: "Company reg. no: C-12345 · Legal note" (empty = nothing to add). */
export function profileFooterText(p: GeneralPrintProfile): string {
  const reg = p.regNo ? `${p.regLabel || "Reg. no"}: ${p.regNo}` : "";
  return [reg, p.legalNote].filter(Boolean).join(" · ");
}

/** Joins the company's own footer text and the profile text, within the footer line's limit. */
export function joinFooter(own: string, extra: string): string {
  const text = [own.trim(), extra.trim()].filter(Boolean).join(" · ");
  return text.slice(0, FOOTER_TEXT_MAX);
}

export type IssueSnapshot = { lang?: string; taxName?: string; taxIdLabel?: string; title?: string };

export function parseIssueSnapshot(raw: unknown): IssueSnapshot | null {
  try {
    const v = typeof raw === "string" ? JSON.parse(raw || "null") : raw;
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const r = v as Record<string, unknown>;
    const out: IssueSnapshot = {};
    if (["en", "ar", "both"].includes(String(r.lang))) out.lang = String(r.lang);
    if (typeof r.taxName === "string" && r.taxName.trim()) out.taxName = clean(r.taxName, 30);
    if (typeof r.taxIdLabel === "string" && r.taxIdLabel.trim()) out.taxIdLabel = clean(r.taxIdLabel, 30);
    if (typeof r.title === "string" && r.title.trim()) out.title = clean(r.title, 60);
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}
