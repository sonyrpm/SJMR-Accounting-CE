/**
 * Tax engine S5 — the VAT of a credit note / debit note is worked out on the server.
 * The screen still sends a VAT figure; the server computes its own from the linked document and keeps it
 * when the two agree within a fils. Pure maths, no database. Same formulas as the screens use today:
 *   linked document   -> inclusiveVatPortion(amount, the document's stored rate / kind)
 *   not linked        -> inclusiveVatPortion(amount, the default tax rate)
 *   returned lines    -> the stored VAT of the returned lines, pro rata to quantity (only when lines are sent
 *                        and they agree with the amount)
 * Zero-rated, exempt and reverse-charge documents give 0, as before.
 */
import { documentRatePercent, inclusiveVatPortion } from "./tax-options.ts";
import { money, num, moneyHalfUnit } from "./money.ts";
import { standardTaxRatePct } from "./tax/accounts.ts";
import { activeRegime } from "./tax/meta.ts";
import { inclusiveReturn, type CreditedReturn } from "./incl-vat-split.ts";

export type NoteLinkedDoc = {
  vatKind: string;
  vatRatePct: number | null;
  /** Fix 487: `inclusive` lines were typed incl. VAT; `net` is their net after the document discount (credit note screen's figure). */
  lines?: { invoiceItemId?: string; itemId: string; quantity: number; amount: number; vatAmount: number; inclusive?: boolean; net?: number; credited?: CreditedReturn }[];
};

/** A normal note may differ from the server figure by one fils (rounding). More is refused. */
export const NOTE_VAT_TOLERANCE_FILS = 1;

const fils = (n: number) => Math.round(money(n) * 100);

/**
 * Fix 956 (General companies): the percent inside a note whose amount is typed (no returned lines). A document with one rate and no
 * levies keeps its rate; one with levies or several rates gives its own tax over its own net. Server and screens use this same figure.
 */
export function noteDocPercent(doc: { vatKind: string | null | undefined; vatRatePct: number | null | undefined; net: number; vat: number }): number {
  const pct = documentRatePercent(doc.vatKind, doc.vatRatePct);
  if (activeRegime() !== "GEN" || String(doc.vatKind || "STANDARD").toUpperCase() !== "STANDARD" || !(doc.net > 0)) return pct;
  return Math.abs(money(doc.vat) - money((doc.net * pct) / 100)) > moneyHalfUnit() * 4 ? (doc.vat / doc.net) * 100 : pct;
}

export function noteRatePct(linked: NoteLinkedDoc | null, defaultPct: number | null): number {
  if (linked) return documentRatePercent(linked.vatKind, linked.vatRatePct);
  return defaultPct == null || !Number.isFinite(defaultPct) ? standardTaxRatePct() : defaultPct;
}

/**
 * VAT of the returned lines (stored line VAT x returned quantity / sold quantity, summed, then rounded to fils).
 * null when the lines cannot be matched to the document or do not agree with the amount: the caller then uses the rate.
 */
export function lineBasedNoteVat(
  amount: number,
  linked: NoteLinkedDoc,
  returned: { itemId: string; quantity: number; invoiceItemId?: string }[],
): { vat: number; rows: number } | null {
  const lines = linked.lines || [];
  if (!returned.length || !lines.length) return null;
  const left = lines.map((l) => ({ ...l, taken: 0, netTaken: 0, vatTaken: 0 }));
  let vat = 0;
  let gross = 0;
  for (const row of returned) {
    let need = row.quantity;
    for (const line of left) {
      if (need <= 1e-9) break;
      if ((row.invoiceItemId ? line.invoiceItemId !== row.invoiceItemId : line.itemId !== row.itemId) || line.quantity <= 0) continue;
      const take = Math.min(need, line.quantity - (line.credited?.quantity ?? 0) - line.taken);
      if (take <= 1e-9) continue;
      if (line.inclusive && line.net !== undefined) {
        // Fix 487: the same split as the credit note screen (VAT = gross part - net part)
        const part = inclusiveReturn(line.net, line.vatAmount, take, line.quantity, {
          quantity: (line.credited?.quantity ?? 0) + line.taken,
          net: money((line.credited?.net ?? 0) + line.netTaken),
          vat: money((line.credited?.vat ?? 0) + line.vatTaken),
        });
        line.netTaken = money(line.netTaken + part.net);
        line.vatTaken = money(line.vatTaken + part.vat);
        vat += part.vat;
        gross += part.net + part.vat;
      } else {
        vat += (line.vatAmount * take) / line.quantity;
        gross += ((line.amount + line.vatAmount) * take) / line.quantity;
      }
      line.taken += take;
      need -= take;
    }
    if (need > 1e-9) return null; // more returned than was sold: do not guess
  }
  if (Math.abs(fils(gross) - fils(amount)) > returned.length) return null; // the amount is not these lines
  return { vat: money(vat), rows: returned.length };
}

export type NoteVatBasis = "rate" | "lines";

export function expectedNoteVat(input: {
  amount: number;
  linked: NoteLinkedDoc | null;
  defaultPct: number | null;
  returned?: { itemId: string; quantity: number; invoiceItemId?: string }[];
}): { vat: number; basis: NoteVatBasis; toleranceFils: number } {
  const amount = money(input.amount);
  if (input.linked && input.returned?.length) {
    const byLines = lineBasedNoteVat(amount, input.linked, input.returned);
    if (byLines) {
      return { vat: byLines.vat, basis: "lines", toleranceFils: Math.max(NOTE_VAT_TOLERANCE_FILS, byLines.rows) };
    }
  }
  return {
    vat: inclusiveVatPortion(amount, noteRatePct(input.linked, input.defaultPct)),
    basis: "rate",
    toleranceFils: NOTE_VAT_TOLERANCE_FILS,
  };
}

/**
 * The VAT to store. A missing screen figure takes the server figure. A figure within tolerance is replaced by the
 * server figure. A bigger difference stops the save.
 */
export function settleNoteVat(input: {
  amount: number;
  browserVat: unknown;
  expected: { vat: number; toleranceFils: number };
  noun: string;
}): { vat: number; corrected: boolean } {
  const raw = input.browserVat;
  if (raw == null || raw === "" || !Number.isFinite(num(raw))) return { vat: input.expected.vat, corrected: false };
  const sent = money(raw);
  const diff = Math.abs(fils(sent) - fils(input.expected.vat));
  if (diff === 0) return { vat: input.expected.vat, corrected: false };
  if (diff <= input.expected.toleranceFils) return { vat: input.expected.vat, corrected: true };
  throw new Error(
    `The VAT on this ${input.noun} (${sent.toFixed(2)}) does not match the VAT worked out from the linked document (${input.expected.vat.toFixed(2)}). Open the ${input.noun} again and save. Nothing was saved.`,
  );
}

/**
 * Fix 315 (audit L4): India GST notes store the tax worked out by the server from the linked document's rates.
 * When that differs from the figure the screen showed, the save says so instead of changing it silently.
 */
export function noteVatNotice(browserVat: unknown, stored: number, noun: string, word = "GST"): string {
  if (browserVat == null || browserVat === "") return "";
  const shown = Number(browserVat);
  if (!Number.isFinite(shown) || Math.abs(shown - stored) < moneyHalfUnit()) return "";
  return `${word} on this ${noun} was saved as ${stored.toFixed(2)}, worked out from the rates of the linked document (the screen showed ${shown.toFixed(2)}).`;
}
