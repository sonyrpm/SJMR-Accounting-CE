/**
 * Tax engine S6 — shadow mode.
 * legacy: the program's own calculation decides (default).
 * shadow: legacy decides; the engine is run on the same inputs and any difference is logged (Developer error history).
 * engine: the engine decides; a difference is still logged, and an engine failure falls back to legacy.
 * Pure helpers; the wiring is in server/tax-rates.ts applyLineTaxes.
 */
import { money } from "@/lib/money";
import type { TaxResult } from "./types.ts";

export type TaxEngineMode = "legacy" | "shadow" | "engine";

export function asTaxEngineMode(value: unknown): TaxEngineMode {
  const v = String(value ?? "").trim().toLowerCase();
  return v === "shadow" || v === "engine" ? v : "legacy";
}

/** What the legacy calculation produced, in the same terms as the engine result. */
export type TaxOutcome = {
  subtotal: number;
  vatAmount: number;
  totalAmount: number;
  kind: string;
  lineVats: number[];
};

export function outcomeOfEngine(result: TaxResult): TaxOutcome {
  return {
    subtotal: result.subtotal,
    vatAmount: result.taxTotal,
    totalAmount: result.total,
    kind: result.kind,
    lineVats: result.lines.map((line) => line.taxes[0]?.amount ?? 0),
  };
}

const fils = (n: number) => Math.round(money(n) * 100);

/** One short line per difference. Empty = the engine agrees with the legacy result. */
export function compareOutcomes(legacy: TaxOutcome, engine: TaxOutcome): string[] {
  const out: string[] = [];
  const figure = (name: string, a: number, b: number) => {
    if (fils(a) !== fils(b)) out.push(`${name}: legacy ${money(a).toFixed(2)}, engine ${money(b).toFixed(2)}`);
  };
  figure("subtotal", legacy.subtotal, engine.subtotal);
  figure("VAT", legacy.vatAmount, engine.vatAmount);
  figure("total", legacy.totalAmount, engine.totalAmount);
  if (legacy.kind !== engine.kind) out.push(`kind: legacy ${legacy.kind}, engine ${engine.kind}`);
  if (legacy.lineVats.length !== engine.lineVats.length) out.push(`lines: legacy ${legacy.lineVats.length}, engine ${engine.lineVats.length}`);
  else legacy.lineVats.forEach((v, i) => figure(`line ${i + 1} VAT`, v, engine.lineVats[i]));
  return out.slice(0, 12);
}
