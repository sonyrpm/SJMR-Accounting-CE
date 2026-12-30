import { regimeFor } from "./regime.ts";
import type { TaxContext, TaxResult } from "./types.ts";

/** Tax of one document: the company's regime pack decides. Pure; nothing is read or saved here. */
export function computeDocumentTax(ctx: TaxContext): TaxResult {
  return regimeFor(ctx.regime).computeDocument(ctx);
}
