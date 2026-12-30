import { formatAmount } from "@/lib/amount-format";
import { creditUse } from "@/lib/credit-limit";

const TONE = { ok: "bg-primary", near: "bg-warn", over: "bg-danger" } as const;

/** Fix 934: how much of the credit limit is used. The colour is never the only sign: the text beside or below it says the same. */
export function CreditMeter({ balance, limit, className = "" }: { balance: number; limit: number | null | undefined; className?: string }) {
  const use = creditUse(balance, limit);
  if (!use) return null;
  return (
    <span aria-hidden="true" className={`block h-1.5 overflow-hidden rounded-full bg-border/70 ${className}`} data-credit-meter={use.tone}>
      <span className={`block h-full rounded-full ${TONE[use.tone]}`} style={{ width: `${use.pct}%` }} />
    </span>
  );
}

export function CreditBar({ balance, limit }: { balance: number; limit: number | null | undefined }) {
  const use = creditUse(balance, limit);
  if (!use) return null;
  return (
    <div data-credit-bar={use.tone}>
      <CreditMeter balance={balance} limit={limit} />
      <p className={`mt-1 text-xs tabular-nums ${use.tone === "over" ? "text-danger" : use.tone === "near" ? "text-warn" : "text-muted"}`}>
        {formatAmount(balance)} of {formatAmount(Number(limit))} {use.over ? `· over by ${formatAmount(use.over)}` : `used · ${formatAmount(use.left)} left`}
      </p>
    </div>
  );
}
