/**
 * Pack GEN (General, any country), Fix 639. One tax with the company's own name and rates, worked out with the same functions as the
 * UAE pack (documentVat, allocateLineVat) on the summed lines per rate, never per line. With the tax off every document has no tax.
 * Splitting a rate into parts and reverse charge settings come with Fix 640.
 */
import { documentVat } from "@/lib/tax-options";
import { allocateLineVat } from "@/lib/vat-allocate";
import { money, moneyHalfUnit } from "@/lib/money";
import { GEN_META, generalTax } from "./meta.ts";
import type { RegimePack, TaxContext, TaxResult } from "../../types.ts";

const COMPONENT = "VAT";

function computeGen(ctx: TaxContext): TaxResult {
  const kindIn = String(ctx.kind || "STANDARD").toUpperCase();
  const off = !generalTax().taxOn;
  const lines = ctx.lines.map((line) => ({ amount: line.amount, rate: off ? 0 : Number(line.ratePct || 0) / 100 }));
  const kindUsed = off ? "EXEMPT" : kindIn;
  const header = documentVat(lines, ctx.discount, kindUsed, ctx.role, { lineVat: false });
  const alloc = allocateLineVat({ lines, discount: ctx.discount, kind: kindUsed, role: ctx.role, lineVat: false });
  const kind = off ? "EXEMPT" : kindIn === "REVERSE" ? "REVERSE" : alloc.vatAmount > moneyHalfUnit() ? "STANDARD" : kindIn;
  const discount = money(ctx.discount);
  const components = off
    ? []
    : ctx.role === "purchase" && kindIn === "REVERSE"
      ? [
          { component: COMPONENT, direction: "OUTPUT" as const, amount: alloc.vatAmount },
          { component: COMPONENT, direction: "INPUT" as const, amount: alloc.vatAmount },
        ]
      : [{ component: COMPONENT, direction: ctx.role === "sale" ? ("OUTPUT" as const) : ("INPUT" as const), amount: alloc.vatAmount }];
  return {
    regime: "GEN",
    packVersion: GEN_META.version,
    subtotal: header.subtotal,
    discount,
    taxable: money(header.subtotal - discount),
    taxTotal: off ? 0 : alloc.vatAmount,
    total: header.totalAmount,
    kind,
    lines: alloc.lines.map((line, index) => ({
      taxable: line.taxable,
      discountShare: line.discountShare,
      taxes: off ? [] : [{ component: COMPONENT, ratePct: Number(ctx.lines[index]?.ratePct || 0), amount: line.vatAmount }],
    })),
    components,
  };
}

export const GEN_PACK: RegimePack = {
  id: GEN_META.id,
  version: GEN_META.version,
  name: GEN_META.name,
  accounts: GEN_META.accounts,
  get standardRatePct() {
    return GEN_META.standardRatePct;
  },
  computeDocument: computeGen,
};
