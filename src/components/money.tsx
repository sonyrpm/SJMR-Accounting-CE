import { CurrencyMark } from "@/components/currency-mark";
import { formatAmount } from "@/lib/amount-format";
import { currencyDisplay, symbolVisible, type CurrencyDisplay, type MoneyRole } from "@/lib/currency-display";
import { parseMark } from "@/lib/currency-mark";
import { currencyMarkUrl } from "@/lib/invoice-theme";

/** One amount. The mark follows the company setting. The number's size does not change when the mark is resized. */
export function Money({ value, currency, role = "screen", display }: { value: number | string; currency?: string; role?: MoneyRole; display?: CurrencyDisplay }) {
  const used = display ?? currencyDisplay();
  const text = formatAmount(value, currency || used.currency);
  if (!symbolVisible(role, used)) return <span className="tabular-nums">{text}</span>;
  const mark = currencyMarkUrl(used.symbol, currency || used.currency);
  if (parseMark(mark).kind === "none") return <span className="tabular-nums">{text}</span>;
  return (
    <span className="inline-flex items-center justify-end gap-[0.35em] tabular-nums" dir="ltr">
      <CurrencyMark mark={mark} imageClass="money-mark" textClass="leading-none" scale={used.scalePct / 100} />
      <span>{text}</span>
    </span>
  );
}
