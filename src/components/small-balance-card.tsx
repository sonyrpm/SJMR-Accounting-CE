import { useState, type ReactNode } from "react";
import { Alert, Button } from "@/components/ui";
import { NumberBox } from "@/components/number-box";
import { SettingRow, SwitchControl } from "@/components/setting-row";
import { listSmallBalances, settleSmallBalance } from "@/lib/server/sales";
import { formatCurrency } from "@/lib/utils";

/**
 * Fix 258 / 259: Settings > Tax rows. The switch settles a small leftover (for example 0.01) as a small discount when a
 * receipt leaves it. The button settles the leftovers that are already there, one journal voucher each (own JV number,
 * Dr Discount Allowed / Cr Accounts Receivable), so no receipt number is used.
 */
export function SmallBalanceRows({
  settle,
  limit,
  onChange,
  mark,
}: {
  settle: boolean;
  limit: number;
  onChange: (next: { small_balance_settle?: boolean; small_balance_limit?: number }) => void;
  mark: (at: string) => ReactNode;
}) {
  const [found, setFound] = useState<Awaited<ReturnType<typeof listSmallBalances>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function check() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      setFound(await listSmallBalances());
    } catch (e) {
      setError(e instanceof Error ? e.message : "The check could not run.");
    } finally {
      setBusy(false);
    }
  }

  const ready = found ? found.rows.filter((r) => !r.blocked) : [];
  const blockedCount = found ? found.rows.length - ready.length : 0;

  async function settleAll() {
    if (!found || ready.length === 0) return;
    if (!window.confirm(`Settle ${ready.length} small balance${ready.length === 1 ? "" : "s"} as a discount? Each one gets its own journal voucher (JV number).${blockedCount ? ` ${blockedCount} with a customer balance that is too low are left out.` : ""}`)) return;
    setBusy(true);
    setError("");
    let done = 0;
    try {
      for (const row of ready) {
        await settleSmallBalance({ data: { invoiceId: row.id } });
        done += 1;
      }
      setMessage(`${done} small balance${done === 1 ? "" : "s"} settled.`);
      setFound(null);
    } catch (e) {
      setError(`${done} settled, then it stopped: ${e instanceof Error ? e.message : "a save failed"}. Press Check again to see what is left.`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SettingRow
        mark={mark("small_balance_settle")}
        title="Settle a small leftover as a discount"
        hint="A receipt that leaves a balance up to the limit adds it as a small discount: the invoice shows PAID, the customer balance is exact."
      >
        <SwitchControl on={settle} label="Settle a small leftover as a discount" onChange={(on) => onChange({ small_balance_settle: on })} />
      </SettingRow>
      <SettingRow mark={mark("small_balance_limit")} title="Largest leftover to settle" hint="0.01 to 1.00.">
        <div className="w-24"><NumberBox label="Largest leftover to settle" min={0.01} max={1} step={0.01} value={limit} onValue={(n) => onChange({ small_balance_limit: n })} /></div>
      </SettingRow>
      <SettingRow wide title="Invoices that already have a small balance" hint="Uses the saved limit. Each one is settled by a journal voucher with its own JV number, dated today.">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" onClick={() => void check()} disabled={busy}>{busy ? "Working..." : "Check"}</Button>
          {found && ready.length > 0 ? <Button type="button" onClick={() => void settleAll()} disabled={busy}>Settle {ready.length} now</Button> : null}
        </div>
      </SettingRow>
      {error ? <div><Alert tone="danger">{error}</Alert></div> : null}
      {message ? <div><Alert tone="success">{message}</Alert></div> : null}
      {found ? (
        found.rows.length === 0 ? (
          <p className="py-1 text-sm text-muted">No unpaid invoice has a balance of {formatCurrency(found.limit)} or less.</p>
        ) : (
          <div className="max-h-48 overflow-auto rounded-md border border-border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase text-muted">
                  <th className="px-2 py-1">Invoice</th>
                  <th className="px-2 py-1">Date</th>
                  <th className="px-2 py-1">Customer</th>
                  <th className="px-2 py-1 text-right">Balance</th>
                  <th className="px-2 py-1 text-right">Customer balance</th>
                </tr>
              </thead>
              <tbody>
                {found.rows.map((r) => (
                  <tr key={r.id} className={r.blocked ? "border-b border-border/60 bg-amber-50 dark:bg-amber-950/30" : "border-b border-border/60"}>
                    <td className="px-2 py-1">{r.invoiceNo}</td>
                    <td className="px-2 py-1">{r.date}</td>
                    <td className="px-2 py-1">{r.customerName}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{r.balance.toFixed(2)}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{r.customerBalance.toFixed(2)}{r.blocked ? <span className="ml-1 text-xs text-amber-700">too low: not settled</span> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      ) : null}
      {found && blockedCount > 0 ? (
        <p className="py-1 text-sm text-muted">{blockedCount} invoice{blockedCount === 1 ? "" : "s"} marked "too low" are left out: the customer's balance is already lower than the leftover (a journal or receipt cleared it). Check the customer's statement; settling would push the customer below zero.</p>
      ) : null}
      {found && found.negatives.length > 0 ? (
        <div className="space-y-1">
          <p className="text-sm font-semibold">Customers below zero that had a small balance settled ({found.negatives.length}). Open their statements and check:</p>
          <ul className="list-disc pl-5 text-sm">
            {found.negatives.map((n) => <li key={n.id}>{n.code ? `${n.code} ` : ""}{n.name}: {n.balance.toFixed(2)}</li>)}
          </ul>
        </div>
      ) : null}
    </>
  );
}
