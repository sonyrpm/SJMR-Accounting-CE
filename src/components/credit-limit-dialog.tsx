import { useEffect, useRef, useState } from "react";
import { Button, Card, Input } from "@/components/ui";
import { Money } from "@/components/money";
import { useConfirmDialog } from "@/components/confirm-dialog";
import { CREDIT_REASON_MAX, creditReasonOk, type CreditAsk } from "@/lib/credit-limit";
import { formatAmount } from "@/lib/amount-format";
import { openAppPath } from "@/lib/doc-window";

/** Fix 934: the question of a save that takes a customer above the credit limit. Null = go back, nothing is saved. */
type Answer = { reason: string } | null;
type Open = { ask: CreditAsk; resolve: (a: Answer) => void };

let open: Open | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const fn of listeners) fn(); };

export function askCreditLimit(ask: CreditAsk): Promise<Answer> {
  if (typeof window === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    open?.resolve(null);
    open = { ask, resolve };
    emit();
  });
}

function answer(a: Answer) {
  const cur = open;
  open = null;
  emit();
  cur?.resolve(a);
}

function Line({ name, value, strong, red }: { name: string; value: number; strong?: boolean; red?: boolean }) {
  return (
    <div className={`flex items-center justify-between gap-4 py-1.5 ${strong ? "font-semibold" : ""} ${red ? "text-danger" : ""}`}>
      <dt>{name}</dt>
      <dd className="tabular-nums"><Money value={value} /></dd>
    </div>
  );
}

export function CreditLimitDialog() {
  const [, setTick] = useState(0);
  const [reason, setReason] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = () => { setReason(""); setTick((n) => n + 1); };
    listeners.add(on);
    return () => { listeners.delete(on); };
  }, []);
  const ask = open?.ask;
  const stopped = ask?.rule === "STOP" && !ask.may;
  const asksReason = ask?.rule === "STOP" && ask.may;
  const canConfirm = stopped ? ask?.receipts === true : !asksReason || creditReasonOk(reason);
  const confirm = () => {
    if (!ask || !canConfirm) return;
    if (!stopped) { answer({ reason: reason.trim() }); return; }
    // The invoice stays open behind; the receipt opens in its own window.
    answer(null);
    void openAppPath(`/receipts/new?customerId=${encodeURIComponent(ask.customerId)}`, `sjmr-receipt-credit-${ask.customerId}`, "New receipt", { separate: true });
  };
  useConfirmDialog(Boolean(ask), rootRef, { onConfirm: confirm, onCancel: () => answer(null), confirmEnabled: canConfirm });
  if (!ask) return null;
  const f = ask.figures, late = ask.overdue;
  const what = ask.overLimit ? "over the credit limit" : "overdue invoices";
  const title = stopped ? `Not saved: ${what}` : asksReason ? (ask.overLimit ? "Save above the credit limit?" : "Save with overdue invoices?") : ask.overLimit ? `${ask.name} goes over the credit limit` : `${ask.name} has overdue invoices`;
  return (
    <div ref={rootRef} className="fixed inset-0 z-[90] flex items-end justify-center bg-ink/50 sm:items-center sm:p-4" data-credit-ask={stopped ? "stop" : asksReason ? "reason" : "warn"}>
      <Card role="dialog" aria-modal="true" aria-labelledby="sjmr-credit-title" className="max-h-[92dvh] w-full overflow-y-auto rounded-b-none pb-[max(1rem,env(safe-area-inset-bottom))] sm:max-w-md sm:rounded-b-xl">
        <h2 id="sjmr-credit-title" className="font-semibold">{title}</h2>
        {stopped || asksReason ? <p className="text-sm text-muted">{ask.name}</p> : null}
        {f ? (
          <dl className="mt-3 divide-y divide-border/60 text-sm">
            <Line name="Balance now" value={f.balance} />
            {f.cheques > 0 ? <Line name="Cheques not cleared yet" value={f.cheques} /> : null}
            <Line name="This invoice, on credit" value={f.adds} />
            <Line name={f.cheques > 0 ? "New balance with cheques" : "New balance"} value={f.after} strong />
            <Line name="Credit limit" value={f.limit} />
            <Line name="Over by" value={f.over} strong red />
          </dl>
        ) : ask.overLimit ? <p className="mt-3 text-sm">This invoice takes the customer above the credit limit.</p> : null}
        {late ? (
          <p className="mt-3 rounded-lg bg-danger-bg px-3 py-2 text-sm text-danger" data-credit-overdue="">
            {late.count === 1 ? "1 invoice is" : `${late.count} invoices are`} {late.allowedDays} {late.allowedDays === 1 ? "day" : "days"} or more past the due date{late.amount > 0 ? `: ${formatAmount(late.amount)}` : ""}. The oldest is {late.oldestDays} {late.oldestDays === 1 ? "day" : "days"} late.
          </p>
        ) : null}
        {stopped ? <p className="mt-3 text-sm text-muted">Take a payment, {ask.overLimit ? "lower the amount, " : ""}or ask a person who may save above the limit. What you typed stays on the screen.</p> : null}
        {asksReason ? (
          <label className="mt-3 block text-sm">
            <span className="font-medium">Reason</span>
            <Input className="mt-1" value={reason} maxLength={CREDIT_REASON_MAX} onChange={(e) => setReason(e.target.value)} autoComplete="off" data-dialog-initial="" />
            <span className="mt-1 block text-xs text-muted">At least 5 letters. Kept in the audit trail.</span>
          </label>
        ) : null}
        <div className="mt-4 flex justify-end gap-2 max-sm:flex-col-reverse max-sm:[&>button]:h-12 max-sm:[&>button]:w-full">
          <Button type="button" variant="secondary" data-dialog-cancel="" {...(asksReason ? {} : { "data-dialog-initial": "" })} onClick={() => answer(null)}>Go back</Button>
          {stopped && !ask.receipts ? null : (
            <Button type="button" variant="primary" data-dialog-confirm="" disabled={!canConfirm} onClick={confirm}>{stopped ? "Receive payment" : asksReason ? "Save above limit" : "Save anyway"}</Button>
          )}
        </div>
      </Card>
    </div>
  );
}
