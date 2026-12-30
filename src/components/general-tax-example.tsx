/** Fix 954: the example invoice beside the tax setup. It is worked out here in the window with the rules of a saved document. */
import { useState } from "react";
import { cn } from "@/lib/utils";
import { money, moneyDecimals } from "@/lib/money";
import { suggestWithheld, whtKinds, whtTotal } from "@/lib/withholding";
import { parseGeneralTax } from "@/lib/tax/packs/gen/profile";
import { previewGeneralTax, type PreviewSide } from "@/lib/general-tax-preview";
import { activeRates, formPayload, isTaxed, rateCode, usualRate, type TaxForm } from "@/lib/general-tax-form";

const ITEMS = [{ name: "Item A", price: 12, quantity: 10 }, { name: "Item B", price: 80, quantity: 1 }];
type View = "sell" | "buy" | "reverse";

const listed = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] || "");

export function GeneralTaxExample({ form }: { form: TaxForm }) {
  const [picked, setView] = useState<View>("sell");
  // a tax whose rates are not ticked yet is on no line (the setup cannot be activated like that)
  const typed = formPayload(form, []) as Record<string, unknown> & { extras: Array<{ rates?: string[] }> };
  const setup = parseGeneralTax({ ...typed, extras: typed.extras.filter((x) => !x.rates || x.rates.length > 0) });
  const view: View = picked === "reverse" && !setup.reverseCharge ? "buy" : picked;
  const side = view === "sell" ? "sales" : "purchases";
  const usual = usualRate(form);
  const rates = activeRates(form.rates).filter((r) => r.scope === "both" || r.scope === side);
  // the second line shows a rate that carries other taxes than the first one, when there is one
  const only = (r: typeof usual) => setup.extras.filter((x) => (x.scope === "both" || x.scope === side) && x.rates?.some((c) => r && c.toLowerCase() === rateCode(r).toLowerCase())).length;
  const used = [usual, rates.find((r) => r !== usual && only(r) !== only(usual)) ?? rates.find((r) => r !== usual) ?? usual];
  const pct = (r: typeof usual) => (r && isTaxed(r.category) ? Number(r.pct) || 0 : 0);
  let doc: PreviewSide | null = null;
  let problem = "";
  try {
    doc = previewGeneralTax(setup, { price: 0, quantity: 0, discount: 0, inclusive: view === "sell" && setup.pricesIncl, reverse: view === "reverse", lines: ITEMS.map((x, i) => ({ ...x, ratePct: pct(used[i]), code: used[i] ? rateCode(used[i]!) : "" })) }, side);
  } catch (e) {
    problem = e instanceof Error ? e.message : "The example could not be worked out.";
  }
  const digits = moneyDecimals();
  const n = (v: number) => v.toLocaleString("en", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const rows = doc?.taxes.filter((t) => t.amount > 0) ?? [];
  // Fix 957: what is kept back when this example is paid in full
  const keep = doc ? whtKinds(setup.withholding, side).map((k) => ({ id: k.id, name: k.name, pct: k.pct, amount: suggestWithheld(k, new Map([["x", { id: "x", net: doc.net, tax: money(doc.total - doc.net), total: doc.total }]]), [{ id: "x", amount: doc.total }]) })).filter((k) => k.amount > 0) : [];
  const back = doc ? doc.tax - doc.notRecovered : 0;
  const say = !setup.taxOn ? "No tax is added to any document."
    : !doc ? problem
      : !pct(usual) ? "Type the percent of the first rate to see the tax."
        : view === "sell" ? `You add ${listed([...new Set(rows.map((t) => t.name))])} on your sales. ${setup.pricesIncl ? "Your prices already hold the tax." : "It comes on top of your price."}`
          : view === "reverse" ? `The supplier sends a bill without tax. You work out ${n(doc.tax)} yourself${back > 0 ? ` and claim ${n(back)} back` : ""}.`
            : setup.inputRecovery === "bill" ? "You decide on each bill if the tax is claimed back."
              : !(back > 0) ? `The ${n(doc.tax)} of tax stays in the cost of what you buy.`
                : doc.notRecovered > 0 ? `You claim ${n(back)} back. ${n(doc.notRecovered)} stays in the cost.`
                  : `You claim the ${n(doc.tax)} of tax back from the tax office.`;
  const views: Array<[View, string]> = [["sell", "You sell"], ["buy", "You buy"], ...(setup.reverseCharge ? ([["reverse", "Reverse charge"]] as Array<[View, string]>) : [])];
  return (
    <aside className="min-w-0 rounded-lg border border-border bg-surface p-4" aria-live="polite" data-tax-example>
      <h3 className="text-sm font-semibold">Example</h3>
      <div className="mt-2 flex rounded-md bg-sunken p-0.5" role="group" aria-label="Example of">
        {views.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={view === id} className={cn("min-h-10 flex-1 rounded px-1 text-sm font-medium", view === id && "bg-surface shadow-sm")} onClick={() => setView(id)}>{label}</button>
        ))}
      </div>
      <p className="my-3 rounded-md bg-primary/10 px-3 py-2 text-sm">{say}</p>
      {doc ? (
        <>
          <table className="w-full text-sm [&_td]:py-1.5 [&_td]:align-top">
            <tbody>
              {ITEMS.map((x, i) => (
                <tr key={x.name} className="border-t border-border">
                  <td>{x.name}<span className="block text-xs text-muted">{x.quantity} × {n(x.price)}{setup.taxOn && used[i]?.name ? ` · ${used[i]?.name}` : ""}</span></td>
                  <td className="text-end tabular-nums">{n(doc.lineNets[i])}</td>
                </tr>
              ))}
              <tr className="border-t border-border"><td>{setup.taxOn ? "Before tax" : "Price"}</td><td className="text-end tabular-nums">{n(doc.net)}</td></tr>
              {view === "reverse" ? null : rows.map((t, i) => (
                <tr key={i} data-example-tax><td>{t.name} {t.perUnit != null ? `${t.perUnit} a unit` : `${t.ratePct}%`}</td><td className="text-end tabular-nums">{n(t.amount)}</td></tr>
              ))}
              <tr className="border-t-2 border-fg text-base font-semibold"><td>Total</td><td className="text-end tabular-nums" data-example-total>{n(doc.total)}</td></tr>
            </tbody>
          </table>
          {keep.length && view !== "reverse" ? (
            <table className="mt-2 w-full text-sm [&_td]:py-1.5" data-example-withheld>
              <tbody>
                {keep.map((k) => <tr key={k.id} className="border-t border-border"><td>{k.name} {k.pct}%, {view === "sell" ? "the customer keeps" : "you keep"}</td><td className="text-end tabular-nums">{n(-k.amount)}</td></tr>)}
                <tr className="border-t border-border font-semibold"><td>{view === "sell" ? "You receive" : "You pay"}</td><td className="text-end tabular-nums">{n(money(doc.total - whtTotal(keep)))}</td></tr>
              </tbody>
            </table>
          ) : null}
          <details className="mt-2">
            <summary className="min-h-10 cursor-pointer py-2 text-sm font-medium">For your accountant</summary>
            <table className="w-full text-xs [&_td]:py-1">
              <thead><tr className="text-muted"><th className="text-start font-medium">Account</th><th className="text-end font-medium">Debit</th><th className="text-end font-medium">Credit</th></tr></thead>
              <tbody>
                {doc.journal.map((j, i) => (
                  <tr key={i} className="border-t border-border"><td>{/^\d/.test(j.account) ? `${j.account} ` : ""}{j.what}</td><td className="text-end tabular-nums">{j.debit ? n(j.debit) : ""}</td><td className="text-end tabular-nums">{j.credit ? n(j.credit) : ""}</td></tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      ) : null}
    </aside>
  );
}
