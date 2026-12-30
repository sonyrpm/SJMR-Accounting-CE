/**
 * Fix 470b: the e-invoice VAT check, exact. No floating point anywhere in the check: every value is a whole number (BigInt) -
 * amounts in fils, quantities, unit prices and the VAT rate as an integer with its scale (5% = 500 / 10,000).
 *
 * The rate rule copies PINT AE aligned-ibrp-s-09 step by step (PINT-jurisdiction-aligned-rules.sch, 1.0.4 and 1.0.5 alike):
 *   u:slack(abs(TaxAmount), round(abs(TaxableAmount) x (Percent div 100) x 10 x 10) div 100, 0.02)
 *   u:slack(exp, val, slack) = exp + slack >= val and exp - slack <= val
 * 1. abs() of the saved taxable amount and of the saved VAT amount, as written in the file (2 decimals);
 * 2. expected VAT = taxable x rate, rounded .5 upwards to whole fils (2.525 -> 2.53);
 * 3. pass when abs(VAT) + 2 fils >= expected AND abs(VAT) - 2 fils <= expected.
 *
 * The check never writes a figure: the e-invoice file carries the saved figures exactly. Saved figures that do not agree with
 * each other are reported as a mismatch (the file is not made) and nothing is corrected. Pure: no database, no screen.
 */

import { allocateLineVat } from "../../../vat-allocate.ts";

/** An exact decimal: value = n / 10^scale. */
export type Dec = { n: bigint; scale: number };

/** The slack of aligned-ibrp-s-09 in fils (0.02, inclusive). */
export const RULE_SLACK_FILS = 2n;

const TEN = 10n;
const pow10 = (k: number): bigint => TEN ** BigInt(k);

/** The exact decimal of a stored number or text (the shortest text that reads back as the same number; 1e-7 forms too). */
export function decOf(v: unknown): Dec {
  let s = typeof v === "bigint" ? v.toString() : typeof v === "number" ? (Number.isFinite(v) ? String(v) : "0") : String(v ?? "0").trim();
  if (!s) s = "0";
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(s);
  if (!m || (!m[2] && !m[3])) throw new Error(`Not a number: ${s}`);
  const sign = m[1] === "-" ? -1n : 1n;
  const whole = m[2] || "0";
  const frac = m[3] || "";
  const exp = m[4] ? parseInt(m[4], 10) : 0;
  let n = BigInt(whole + frac);
  let scale = frac.length - exp;
  if (scale < 0) {
    n *= pow10(-scale);
    scale = 0;
  }
  return { n: sign * n, scale };
}

/** num / den rounded half away from zero (den > 0). On the abs() values of the rule this is .5 upwards, as XPath round(). */
export function roundDiv(num: bigint, den: bigint): bigint {
  if (den <= 0n) throw new Error("roundDiv needs a positive divisor");
  const neg = num < 0n;
  const a = neg ? -num : num;
  const q = (2n * a + den) / (2n * den);
  return neg ? -q : q;
}

const abs = (v: bigint): bigint => (v < 0n ? -v : v);

/** A decimal rounded to whole fils (2 decimals), half away from zero. */
export function filsOfDec(d: Dec): bigint {
  return d.scale <= 2 ? d.n * pow10(2 - d.scale) : roundDiv(d.n, pow10(d.scale - 2));
}

/** A stored amount in whole fils. */
export function filsOf(v: unknown): bigint {
  return filsOfDec(decOf(v));
}

/** Fils as text with 2 decimals (255 -> "2.55", -10 -> "-0.10"). */
export function filsText(f: bigint): string {
  const neg = f < 0n;
  const a = abs(f);
  const s = `${a / 100n}.${(a % 100n).toString().padStart(2, "0")}`;
  return neg ? `-${s}` : s;
}

/** A decimal as plain text (no trailing zeros). */
export function decText(d: Dec): string {
  const neg = d.n < 0n;
  let s = abs(d.n).toString();
  if (d.scale > 0) {
    s = s.padStart(d.scale + 1, "0");
    s = `${s.slice(0, s.length - d.scale)}.${s.slice(s.length - d.scale)}`.replace(/0+$/, "").replace(/\.$/, "");
  }
  return neg ? `-${s}` : s;
}

/** The VAT percent as the file writes it (cbc:Percent, at most 2 decimals). */
export function percentAsWritten(ratePct: unknown): Dec {
  const d = decOf(ratePct);
  if (d.scale <= 2) return d;
  return { n: roundDiv(d.n, pow10(d.scale - 2)), scale: 2 };
}

/** Step 2: expected VAT in fils = round(abs(taxable) x percent / 100), .5 upwards. */
export function expectedVatFils(taxableFils: bigint, ratePct: unknown): bigint {
  const pct = percentAsWritten(ratePct);
  // fils x (pct.n / 10^scale) / 100
  return roundDiv(abs(taxableFils) * abs(pct.n), 100n * pow10(pct.scale));
}

export type RuleResult = { ok: boolean; vatFils: bigint; expectedFils: bigint };

/** Steps 1 to 3 of aligned-ibrp-s-09 for one VAT breakdown (standard rated). */
export function rateRule(vatFils: bigint, taxableFils: bigint, ratePct: unknown): RuleResult {
  const vat = abs(vatFils);
  const expected = expectedVatFils(taxableFils, ratePct);
  return { ok: vat + RULE_SLACK_FILS >= expected && vat - RULE_SLACK_FILS <= expected, vatFils: vat, expectedFils: expected };
}

/** A line net in fils = round(quantity x unit price), with every stored decimal of both, half away from zero. */
export function lineNetFils(quantity: unknown, unitPrice: unknown): bigint {
  const q = decOf(quantity);
  const p = decOf(unitPrice);
  return filsOfDec({ n: q.n * p.n, scale: q.scale + p.scale });
}

/** Wafeq rounds the VAT-inclusive line quote and its converted net separately. */
export function wafeqInclusiveNetFils(quantity: number, price: number, ratePct: number): bigint {
  const qty = decOf(quantity);
  const unit = decOf(price);
  const rate = decOf(ratePct);
  const basis = 100n * pow10(rate.scale);
  return roundDiv(qty.n * unit.n * 100n * basis, pow10(qty.scale + unit.scale) * (basis + rate.n));
}

/** Find VAT-inclusive credit prices whose quotes preserve the posted payable and each posted net. */
export function wafeqRoundedCreditPrices(lines: readonly { quantity: number; gross: number; ratePct: number }[], payable: bigint): number[] | null {
  if (lines.some(line => line.quantity <= 0 || line.gross < 0 || line.ratePct < 0)) return null;
  const quotes = lines.map(line => {
    const net = filsOf(line.gross);
    const rate = decOf(line.ratePct);
    const basis = 100n * pow10(rate.scale);
    const factor = basis + rate.n;
    // Use 2 × basis as a common denominator for the open-ended net rounding interval.
    const scale = 2n * basis;
    const lower = net > 0n ? (2n * net - 1n) * factor : 0n;
    const upper = (2n * net + 1n) * factor;
    return {
      lower, upper, scale,
      min: (lower + basis) / scale,
      max: (upper + basis - 1n) / scale,
      amount: roundDiv(net * factor, basis),
    };
  });
  let remaining = payable - quotes.reduce((sum, quote) => sum + quote.amount, 0n);
  for (const quote of quotes) {
    const change = remaining > 0n ? quote.max - quote.amount : quote.min - quote.amount;
    const applied = remaining > 0n ? (remaining < change ? remaining : change) : (remaining > change ? remaining : change);
    quote.amount += applied;
    remaining -= applied;
  }
  if (remaining !== 0n) return null;
  const prices = quotes.map((quote, index) => {
    const line = lines[index];
    const exactQuote = Number(quote.amount) / 100 / line.quantity;
    if (lineNetFils(line.quantity, exactQuote) === quote.amount && wafeqInclusiveNetFils(line.quantity, exactQuote, line.ratePct) === filsOf(line.gross)) return exactQuote;
    const start = quote.amount * quote.scale - quote.scale / 2n;
    const end = start + quote.scale;
    const lower = start > quote.lower ? start : quote.lower;
    const upper = end < quote.upper ? end : quote.upper;
    return Number(lower + upper) / Number(2n * quote.scale) / 100 / line.quantity;
  });
  return prices.every((price, index) => {
    const line = lines[index];
    return price > 0 && Number.isFinite(price) && lineNetFils(line.quantity, price) === quotes[index].amount &&
      wafeqInclusiveNetFils(line.quantity, price, line.ratePct) === filsOf(line.gross);
  }) ? prices : null;
}

/** One line as the e-invoice file carries it. */
/** Fix 629: E = exempt (no VAT, an exemption reason in the file). Z and E carry no VAT. */
export type VatLine = { gross: number; discount: number; vat: number; ratePct: number; category: "S" | "Z" | "E" };

/** The rate used by the UAE invoice XML for the saved line. */
export function invoiceVatRate(kind: string, headerRate: unknown, lineRate: unknown): number {
  if (kind === "ZERO") return 0;
  const rate = lineRate == null || lineRate === "" ? headerRate ?? 5 : lineRate;
  const n = typeof rate === "number" ? rate : parseFloat(String(rate));
  return Number.isFinite(n) ? n : 0;
}

// Match the amount normalization of the PINT file builder.
const r2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Fix 470b: the VAT lines of an invoice as its e-invoice file carries them - the SAVED line net and line VAT, the share of the
 * header discount (largest remainder, the same split as the books), category Z for zero rated. Used by the file and by the Save
 * warning, so both check the same figures. Throws when the discount cannot be split.
 */
export function invoiceVatLines(rows: Array<{ amount: number; vat: number; ratePct: number }>, discount: number, vatKind: string): VatLine[] {
  const kind = String(vatKind || "STANDARD").toUpperCase();
  const shares = allocateLineVat({ lines: rows.map((r) => ({ amount: r.amount, rate: r.ratePct / 100 })), discount, kind, role: "sale" }).lines.map((l) => l.discountShare);
  return rows.map((r, i) => {
    // Fix 629: an exempt invoice carries its lines as E (no VAT); the saved VAT stays as it is so a wrong figure is still named
    if (kind === "EXEMPT") return { gross: r2(r.amount), discount: shares[i] || 0, vat: r2(r.vat), ratePct: 0, category: "E" };
    const zero = kind === "ZERO" || r.ratePct === 0;
    return { gross: r2(r.amount), discount: shares[i] || 0, vat: zero ? 0 : r2(r.vat), ratePct: zero ? 0 : r.ratePct, category: zero ? "Z" : "S" };
  });
}

/** Fix 470b: the rate of a saved credit note line (VAT / net; a rounded line keeps the rate of its invoice). */
export function creditLineRate(net: number, vat: number, linkedRate: number | null): number {
  let rate = net > 0 ? Math.round((vat / net) * 10000) / 100 : 0;
  if (linkedRate != null && vat > 0 && Math.abs(rate - linkedRate) <= 1) rate = linkedRate;
  return rate;
}

/** Fix 470b: the VAT lines of a credit note as its e-invoice file carries them (saved net and VAT, no discount). Fix 629: a note on an exempt invoice is exempt (E). */
export function creditVatLines(rows: Array<{ amount: number; vat: number }>, linkedRate: number | null, exempt = false): VatLine[] {
  return rows.map((r) => {
    const net = r2(r.amount);
    const vat = r2(r.vat);
    const zero = vat === 0;
    if (exempt) return { gross: net, discount: 0, vat, ratePct: 0, category: "E" };
    return { gross: net, discount: 0, vat: zero ? 0 : vat, ratePct: zero ? 0 : creditLineRate(net, vat, linkedRate), category: zero ? "Z" : "S" };
  });
}

export type VatGroup = { category: "S" | "Z" | "E"; percent: string; taxableFils: bigint; vatFils: bigint };

/** The VAT breakdowns of the file: one per category and percent, from the saved line figures (net after its discount share). */
export function vatGroups(lines: VatLine[]): VatGroup[] {
  const out = new Map<string, VatGroup>();
  for (const l of lines) {
    const percent = l.category !== "S" ? "0" : decText(percentAsWritten(l.ratePct));
    const key = `${l.category}:${percent}`;
    const g = out.get(key) || { category: l.category, percent, taxableFils: 0n, vatFils: 0n };
    g.taxableFils += filsOf(l.gross) - filsOf(l.discount);
    g.vatFils += l.category !== "S" ? 0n : filsOf(l.vat);
    out.set(key, g);
  }
  return [...out.values()];
}

/** The plan's reason for one rate (also shown by the E-invoice panel for the same document). */
export function vatRuleReason(percent: string, vatFils: bigint, expectedFils: bigint): string {
  return `The ${percent}% VAT (${filsText(vatFils)}) differs from ${percent}% of the net amount (${filsText(expectedFils)}) by more than 0.02 (PINT rule aligned-ibrp-s-09).`;
}

/** aligned-ibrp-s-09 on every standard-rated breakdown; one reason per rate that fails. Zero rated lines are checked on their own. */
export function vatRuleReasons(lines: VatLine[]): string[] {
  const out: string[] = [];
  for (const g of vatGroups(lines)) {
    if (g.category !== "S") continue;
    const r = rateRule(g.vatFils, g.taxableFils, g.percent);
    if (!r.ok) out.push(vatRuleReason(g.percent, r.vatFils, r.expectedFils));
  }
  return out;
}

/** The plan's Save warning: the first line, then the reason of each rate that fails. */
export function saveWarningText(kind: "invoice" | "credit-note", reasons: string[]): string {
  return [`This ${kind === "invoice" ? "invoice" : "credit note"} cannot currently generate a compliant e-invoice.`, ...reasons].join("\n");
}

export type SavedFigures = {
  /** "Invoice FZ-INV/2026/0045" or "Credit note CN-1". */
  document: string;
  lines: Array<{ quantity: unknown; unitPrice: unknown; net: unknown; vat: unknown }>;
  /** Invoices: every line net must be quantity x price (an invoice line has no discount of its own). */
  checkLineNet: boolean;
  /** The saved VAT of the document; the line VATs must add up to it. */
  headerVat: unknown;
};

export const MISMATCH_TAIL = "The e-invoice file was not made. Nothing was corrected.";

/** Saved figures that do not agree with each other, named by document, line and both figures. Empty when they agree. */
export function savedFigureMismatches(f: SavedFigures): string[] {
  const out: string[] = [];
  f.lines.forEach((l, i) => {
    if (!f.checkLineNet) return;
    const saved = filsOf(l.net);
    const calc = lineNetFils(l.quantity, l.unitPrice);
    if (saved !== calc) {
      out.push(`${f.document}, line ${i + 1}: the saved net amount (${filsText(saved)}) is not quantity x price (${decText(decOf(l.quantity))} x ${decText(decOf(l.unitPrice))} = ${filsText(calc)}).`);
    }
  });
  const lineVat = f.lines.reduce((s, l) => s + filsOf(l.vat), 0n);
  const head = filsOf(f.headerVat);
  if (lineVat !== head) out.push(`${f.document}: the line VAT adds up to ${filsText(lineVat)} but the saved VAT of the document is ${filsText(head)}.`);
  if (out.length) out.push(MISMATCH_TAIL);
  return out;
}

/** The lines (net + VAT) plus round-off against the saved total, exactly. Null when they agree, else both figures in fils. */
export function totalMismatch(lines: VatLine[], roundOff: unknown, storedTotal: unknown): { lines: bigint; total: bigint } | null {
  const sum = lines.reduce((s, l) => s + filsOf(l.gross) - filsOf(l.discount) + (l.category !== "S" ? 0n : filsOf(l.vat)), 0n) + filsOf(roundOff);
  const total = filsOf(storedTotal);
  return sum === total ? null : { lines: sum, total };
}
