/**
 * Fix 650 (General companies): "Explain calculation" under a line's tax code: the line's net, its tax code and rate, its tax, each
 * extra tax with its base, and the line total. Worked out with the same rules as the save (general-extras.ts); the saved figures
 * come from the server.
 */
import { useState } from "react";
import { computeExtras } from "@/lib/general-extras";
import { formatAmount } from "@/lib/amount-format";
import { money } from "@/lib/money";
import type { GeneralExtraTax } from "@/lib/tax/packs/gen/profile";

export function taxSourceWord(source: string): string {
  return source === "manual" ? "Chosen on this line" : source === "party" ? "From the customer / vendor" : source === "item" ? "From the item" : "From the document";
}

export function TaxLineExplain({ amount, quantity, ratePct, tax, code, rateCode, extras, side = "sales" }: { amount: number; quantity: number; ratePct: number; tax: number; code: string; /** Fix 956: the short code of the rate */ rateCode?: string; extras: GeneralExtraTax[]; side?: "sales" | "purchases" }) {
  const [open, setOpen] = useState(false);
  const extra = computeExtras(extras, side, [{ amount, quantity, tax, ratePct, code: rateCode }], 0);
  return (
    <div className="text-[10px]">
      <button type="button" className="text-primary underline" onClick={() => setOpen(!open)} aria-expanded={open}>
        Explain calculation
      </button>
      {open ? (
        <div className="mt-1 space-y-0.5 rounded border border-border bg-surface p-1 text-left" data-tax-explain>
          <div>Net {formatAmount(amount)} (before the document discount)</div>
          <div>{code || "Tax"} {money(ratePct)}% of {formatAmount(amount)} = {formatAmount(tax)}</div>
          {extra.taxes.map((x) => {
            const def = extras[x.index];
            return <div key={x.index}>{x.name}: {def.kind === "fixed" ? `${def.value} x ${x.base} units` : `${def.value}% of ${formatAmount(x.base)}${def.compound ? " (with the taxes before it)" : ""}`} = {formatAmount(x.amount)}</div>;
          })}
          <div className="font-semibold">Line total {formatAmount(money(amount + tax + extra.total))}</div>
        </div>
      ) : null}
    </div>
  );
}
