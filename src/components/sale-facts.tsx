import { useEffect, useMemo, useState } from "react";
import { CreditMeter } from "@/components/credit-bar";
import { Money } from "@/components/money";
import { useBooksChangedTick } from "@/lib/books-changed-client";
import { creditState, lastPriceFor, NO_FACTS, qtyText, type PartyFacts, type ItemFacts, type LastPrice, type SaleFacts } from "@/lib/sale-facts";
import { saleFacts } from "@/lib/server/sale-facts";
import { formatAmount } from "@/lib/amount-format";
import { moneyHalfUnit } from "@/lib/money";
import { formatDate } from "@/lib/utils";

/** The facts of the open form, read again when the customer or vendor, the items or the books change. A failed read shows nothing: the form works without them. */
export function useSaleFacts(on: boolean, partyId: string, lines: ReadonlyArray<{ itemId?: string | null }>, side: "sale" | "purchase" = "sale", voucher = false): SaleFacts {
  const tick = useBooksChangedTick();
  const key = useMemo(() => [...new Set(lines.map((l) => l.itemId || "").filter(Boolean))].sort().join(","), [lines]);
  const [facts, setFacts] = useState<{ for: string; data: SaleFacts }>({ for: "", data: NO_FACTS });
  useEffect(() => {
    if (!on || (!partyId && !key)) return;
    let live = true;
    const t = window.setTimeout(() => {
      saleFacts({ data: { side, partyId, itemIds: key ? key.split(",") : [], ...(voucher ? { voucher } : {}) } })
        .then((data) => { if (live) setFacts({ for: partyId, data }); })
        .catch(() => { if (live) setFacts({ for: "", data: NO_FACTS }); });
    }, 120);
    return () => { live = false; window.clearTimeout(t); };
  }, [on, side, partyId, key, tick, voucher]);
  // never the figures of the party chosen before
  return on && facts.for === partyId ? facts.data : NO_FACTS;
}

const CHIP = "inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-xs tabular-nums";

export function PartyRow({ facts, adds = 0, vendor = false }: { facts: PartyFacts; adds?: number; vendor?: boolean }) {
  const credit = creditState(facts, adds);
  const used = facts.balance + (facts.cheques || 0);
  const ahead = facts.balance <= -moneyHalfUnit(); // a rest smaller than the smallest coin is no credit
  return (
    <>
      <span className={`${CHIP} bg-sunken/60`} data-fact="balance">{ahead ? (vendor ? "Paid ahead" : "In credit") : vendor ? "We owe" : "Balance"} <b className="font-semibold"><Money value={Math.abs(facts.balance)} /></b></span>
      {facts.overdue > 0 ? <span className={`${CHIP} bg-danger-bg text-danger`} data-fact="overdue">Overdue <b className="font-semibold"><Money value={facts.overdue} /></b> · oldest {facts.oldestDays} {facts.oldestDays === 1 ? "day" : "days"}</span> : null}
      {credit ? (
        <span className={`${CHIP} max-w-full flex-wrap gap-x-2 ${!credit.over ? "bg-sunken/60" : facts.rule === "STOP" ? "bg-danger-bg text-danger" : "bg-warn-bg text-warn"}`} data-fact="credit">
          <CreditMeter balance={used + adds} limit={credit.limit} className="w-12" />
          {facts.cheques ? <span>Cheques not cleared <b className="font-semibold"><Money value={facts.cheques} /></b></span> : null}
          {adds > 0 ? <span>After this {vendor ? "bill" : "invoice"} <b className="font-semibold"><Money value={used + adds} /></b></span> : null}
          <span>Credit limit <b className="font-semibold"><Money value={credit.limit} /></b> · {credit.over ? "over by" : "left"} <b className="font-semibold"><Money value={credit.over || credit.left - adds} /></b></span>
        </span>
      ) : null}
    </>
  );
}

/** Under the item box of a line: the stock (red when the lines ask for more) and the last price with this customer or vendor, which a click puts on the line. In a narrow item column the price goes to a second line; nothing is cut. */
export function LineFacts({ item, short, party, vendor = false, factor, keepsGross, onPrice }: {
  item?: ItemFacts; short: number; party: boolean; vendor?: boolean; factor?: number; keepsGross: boolean; onPrice: (price: number, incl: boolean) => void;
}) {
  if (!item) return null;
  const last: LastPrice | null = item.last, use = last ? lastPriceFor(last, factor, keepsGross) : null;
  return (
    <div className="line-facts text-muted" data-line-facts="">
      {item.kind ? <span>{item.kind}</span> : <span className={short > 0 ? "font-semibold text-danger" : ""}>Stock {qtyText(item.stock)} {item.unit}{short > 0 ? `, ${qtyText(short)} short` : ""}</span>}
      {party ? <span>{last && use ? <>Last price <button type="button" tabIndex={-1} className="font-semibold text-primary hover:underline" title="Use this price on the line" onClick={() => onPrice(use.price, use.incl)}>{formatAmount(use.price)}{use.incl ? " incl." : ""} on {formatDate(last.date)}</button></> : vendor ? "Not bought from this vendor before" : "Not sold to this customer before"}</span> : null}
    </div>
  );
}
