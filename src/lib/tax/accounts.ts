/**
 * Tax engine S4 — tax account roles.
 * Code that posts or checks tax accounts asks for a ROLE ("tax.output.VAT", "tax.input.VAT"); the company's
 * regime pack says which ledger account that is. For regime AE (UAE) the answers are the same codes used
 * before (output 6014, input 2010), so journals are identical.
 * This file reads only the light pack facts (meta.ts), so any module can use it without loading the tax engine.
 */
import { packMeta } from "./meta.ts";

export type TaxAccountRole = "tax.output.VAT" | "tax.input.VAT" | `tax.output.${string}` | `tax.input.${string}`;

/**
 * Ledger account code of a tax role. An empty regime means the open company's.
 * "tax.output.VAT" / "tax.input.VAT" are the regime's main accounts; a component of a regime with several taxes
 * (for example "tax.output.CGST") is named by its pack.
 */
export function taxAccount(role: TaxAccountRole, regime: string = ""): string {
  const meta = packMeta(regime);
  if (role === "tax.output.VAT") return meta.accounts.output;
  if (role === "tax.input.VAT") return meta.accounts.input;
  const match = /^tax\.(output|input)\.([A-Za-z0-9_]+)$/.exec(String(role));
  const code = match ? meta.components?.[match[2]]?.[match[1] as "output" | "input"] : "";
  if (!code) throw new Error(`Unknown tax account role "${String(role)}"`);
  return code;
}

/** Every tax account of the regime, components included (for control-account lists). */
export function taxAccountCodes(regime: string = ""): string[] {
  const meta = packMeta(regime);
  const codes = [meta.accounts.output, meta.accounts.input];
  for (const part of [...Object.values(meta.components || {}), ...(meta.partAccounts || [])]) {
    for (const code of [part.output, part.input]) if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

/** The regime's usual rate in percent, for checks that compare an imported document with the usual rate. */
export function standardTaxRatePct(regime: string = ""): number {
  return packMeta(regime).standardRatePct;
}
