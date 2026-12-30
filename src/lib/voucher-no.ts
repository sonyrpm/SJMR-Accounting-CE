export function isCashVoucherNo(no?: string | null) {
  return /^cash$/i.test(String(no || "").trim());
}

export function isManualNumbering(mode?: string | null) {
  return /^manual$/i.test(String(mode || "").trim());
}

export function formatExcelDate(iso?: string | null) {
  const s = String(iso || "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  return s;
}

export function formatChequeRef(voucherNo: string, chequeNo?: string | null, chequeDate?: string | null) {
  const v = String(voucherNo || "").trim();
  const no = String(chequeNo || "").trim();
  const dt = formatExcelDate(chequeDate);
  if (!no && !dt) return v;
  return `${v} (Chq${no}${dt ? ", " + dt : ""})`;
}

/** Show a journal number once. Stored digits are not padded or rewritten. */
export function formatJvLabel(jvNo?: string | null, fallbackEntry?: number | string | null): string {
  const raw = String(jvNo || "").trim();
  if (raw) {
    if (/^jv(?:[\s-]|$)/i.test(raw)) {
      const rest = raw.replace(/^(?:jv[\s-]*)+/i, "").trim();
      if (/^\d+$/.test(rest)) return `JV-${rest}`;
      return rest ? `JV-${rest}` : "JV";
    }
    return raw;
  }
  const entry = String(fallbackEntry ?? "").trim();
  return entry ? `Entry ${entry}` : "";
}

/**
 * Format a newly typed voucher number.
 * Width is a minimum digit count. 0 adds no zeros. An already qualified
 * reference is not prefixed again and is not re-padded.
 */
export function formatVoucherNo(raw: string, prefix: string, padWidth = 4) {
  const v = String(raw || "").trim();
  if (!v) return "";
  if (isCashVoucherNo(v)) return "Cash";
  const p = String(prefix || "");
  if (p && v.toLowerCase().startsWith(p.toLowerCase())) return v;
  const width = Number.isFinite(Number(padWidth)) ? Math.max(0, Math.floor(Number(padWidth))) : 0;
  if (/^\d+$/.test(v)) {
    if (v.length > 15) return `${p}${v}`;
    const body = v.length >= width ? v : v.padStart(width, "0");
    return `${p}${body}`;
  }
  if (/[A-Za-z]/.test(v)) return v;
  return `${p}${v}`;
}

/** Edit save: an unchanged full number or its original suffix stays exactly as stored. */
export function resolveEditedVoucherNo(input: {
  stored: string;
  submitted: unknown;
  prefix: string;
  width: number;
}): { no: string; blank: boolean; unchanged: boolean } {
  const stored = String(input.stored || "").trim();
  if (input.submitted == null) return { no: stored, blank: !stored, unchanged: true };
  const submitted = String(input.submitted).trim();
  if (!submitted) return { no: "", blank: true, unchanged: false };
  if (submitted === stored) return { no: stored, blank: false, unchanged: true };
  const suffix = voucherNoInputValue(stored, input.prefix);
  if (suffix && submitted === suffix) return { no: stored, blank: false, unchanged: true };
  const formatted = formatVoucherNo(submitted, input.prefix, input.width);
  return { no: formatted, blank: !formatted, unchanged: formatted === stored };
}

/** Replace a generated "Receipt RV-69" lead only. User text that does not start that way is kept. */
export function replaceLeadingDocRef(text: string, label: string, oldNo: string, newNo: string) {
  const raw = String(text || "");
  const lead = `${label} ${oldNo}`;
  if (!oldNo || oldNo === newNo || !raw.startsWith(lead)) return raw;
  return `${label} ${newNo}${raw.slice(lead.length)}`;
}

export function voucherNoInputValue(stored: string, prefix: string) {
  const v = String(stored || "").trim();
  if (!v) return "";
  if (isCashVoucherNo(v)) return "Cash";
  const p = String(prefix || "");
  if (p && v.toLowerCase().startsWith(p.toLowerCase())) return v.slice(p.length);
  return v;
}
