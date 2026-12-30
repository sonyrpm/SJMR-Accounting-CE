/**
 * Pack AE (UAE VAT). It only wraps the functions the program already uses, so results are the same:
 *  - header VAT and total: documentVat (tax-options.ts)
 *  - line VAT: allocateLineVat (vat-allocate.ts)
 * Fix 408: UAE VAT is worked out per line (FTA VATP006, Executive Regulations Art. 61): the document discount is shared over
 * the lines first, each line's VAT is rounded half up on its own, and the document VAT is the sum of the line VATs.
 * Fix 409 / Fix 481: Developer > UAE item line VAT rounding (settings.vat_line_rounding) is Off by default (per rate on the summed lines, MoF e-invoicing guidelines v2.1 §12.2 item 5); explicit On turns per-line VAT on per company.
 * Nothing here has its own rate or rounding.
 */
import { documentVat } from "@/lib/tax-options";
import { lineVatChoice } from "../../meta.ts";
import { allocateLineVat } from "@/lib/vat-allocate";
import { money } from "@/lib/money";
import { AE_EINVOICE_STUB } from "./einvoice.ts";
import { AE_META } from "./meta.ts";
import type { RegimePack, TaxContext, TaxResult } from "../../types.ts";

export const AE_PACK_VERSION = AE_META.version;
const COMPONENT = "VAT";

function computeAe(ctx: TaxContext): TaxResult {
  // Fix 481: UAE per-line VAT is Off by default (null or false -> per rate on the summed lines); only explicit true enables per-line VAT
  const perLine = AE_META.lineVat === true && lineVatChoice() === true;
  const lines = ctx.lines.map((line) => ({ amount: line.amount, rate: Number(line.ratePct || 0) / 100 }));
  const header = documentVat(lines, ctx.discount, ctx.kind, ctx.role, { lineVat: perLine });
  const alloc = allocateLineVat({ lines, discount: ctx.discount, kind: ctx.kind, role: ctx.role, lineVat: perLine });
  const kindIn = String(ctx.kind || "STANDARD").toUpperCase();
  const kind = kindIn === "REVERSE" ? "REVERSE" : alloc.vatAmount > 0.005 ? "STANDARD" : kindIn;
  const discount = money(ctx.discount);
  const components =
    ctx.role === "purchase" && kindIn === "REVERSE"
      ? [
          { component: COMPONENT, direction: "OUTPUT" as const, amount: alloc.vatAmount },
          { component: COMPONENT, direction: "INPUT" as const, amount: alloc.vatAmount },
        ]
      : [{ component: COMPONENT, direction: ctx.role === "sale" ? ("OUTPUT" as const) : ("INPUT" as const), amount: alloc.vatAmount }];
  return {
    regime: "AE",
    packVersion: AE_PACK_VERSION,
    subtotal: header.subtotal,
    discount,
    taxable: money(header.subtotal - discount),
    taxTotal: alloc.vatAmount,
    total: header.totalAmount,
    kind,
    lines: alloc.lines.map((line, index) => ({
      taxable: line.taxable,
      discountShare: line.discountShare,
      taxes: [{ component: COMPONENT, ratePct: Number(ctx.lines[index]?.ratePct || 0), amount: line.vatAmount }],
    })),
    components,
  };
}

export const AE_PACK: RegimePack = {
  id: AE_META.id,
  version: AE_META.version,
  name: AE_META.name,
  accounts: AE_META.accounts,
  standardRatePct: AE_META.standardRatePct,
  computeDocument: computeAe,
  eInvoice: [AE_EINVOICE_STUB],
};
