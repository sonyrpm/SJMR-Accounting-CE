/**
 * Features built for UAE VAT books only: CWV importer (.vyb files), Tally XML import and export, VAT 201.
 * They refuse a company that uses another country's tax rules, so nothing is posted or exported with the wrong
 * accounts, rates or return boxes. The open company's regime is read like every other tax lookup.
 */
import { activeRegime, packMeta } from "./meta.ts";

export const UAE_ONLY_REGIME = "AE";

/** Filing and settlement figures use the tax pack currency, independent of invoice display preferences. */
export function uaeReportCurrency(): string { return packMeta(UAE_ONLY_REGIME).currency; }

/** Empty text when the open company uses UAE VAT rules; otherwise the reason to show. */
export function uaeBooksProblem(feature: string): string {
  const regime = activeRegime();
  if (regime === UAE_ONLY_REGIME) return "";
  let name = regime;
  try {
    name = packMeta(regime).countryName;
  } catch {
    /* an unknown regime keeps its code */
  }
  return `${feature} is built for UAE VAT books. This company uses ${name} tax rules. Nothing was done.`;
}

export function assertUaeBooks(feature: string): void {
  const problem = uaeBooksProblem(feature);
  if (problem) throw new Error(problem);
}
