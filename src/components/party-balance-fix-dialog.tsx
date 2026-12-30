import { useEffect, useRef, useState } from "react";
import { Alert, Button, Field, FormDialog, Input, Textarea } from "@/components/ui";
import { fixPartyBalance, partyBalanceFixInfo } from "@/lib/server/party-balance-fix";
import { money } from "@/lib/money";
import { nid } from "@/lib/ids";
import type { PartyFixAction, PartySide } from "@/lib/party-balance-fix";

type Info = Awaited<ReturnType<typeof partyBalanceFixInfo>>;

/** Auditor "Fix opening balance" for one Party balance review finding. Reads fresh balances; nothing changes until Confirm. */
export function PartyBalanceFixDialog({ side, partyId, onClose, onDone, canPost, canClear }: { side: PartySide; partyId: string; onClose: () => void; onDone: (message: string) => void; canPost: boolean; canClear: boolean }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [amount, setAmount] = useState(""), [date, setDate] = useState(""), [reason, setReason] = useState("");
  const [action, setAction] = useState<PartyFixAction>(canPost ? "post" : "clear");
  const [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const key = useRef(nid().replace(/[^A-Za-z0-9_-]/g, "").padEnd(12, "0"));
  useEffect(() => {
    let live = true;
    partyBalanceFixInfo({ data: { side, partyId } }).then(next => {
      if (!live) return;
      setInfo(next); setAmount(next.difference.toFixed(2)); setDate(next.date);
      // A tiny difference (rounding) is usually a wrong stored value: suggest clearing it.
      if (canClear && (Math.abs(next.difference) <= 0.05 || !next.postAllowed)) setAction("clear");
    }).catch(e => { if (live) setErr(e instanceof Error ? e.message : "Could not read this party."); });
    return () => { live = false; };
  }, [side, partyId, canClear]);
  const value = Number(amount);
  // Same rule as the auditor: when the document-backed journal balance already equals the stored balance, no opening journal is offered.
  const postOffered = Boolean(info?.postAllowed);
  const valid = Boolean(info) && (action !== "post" || postOffered) && amount.trim() !== "" && Number.isFinite(value) && Math.abs(money(value)) >= 0.005 && (action === "post" ? Boolean(date) : reason.trim().length >= 3);
  const who = side === "customer" ? "Customer" : "Vendor";
  const debitParty = (side === "customer") === value > 0;
  async function confirm() {
    if (!valid || busy) return;
    setBusy(true); setErr("");
    try {
      const r = await fixPartyBalance({ data: { key: key.current, side, partyId, action, amount: money(value), date, reason } });
      onDone(r.action === "post" ? `Opening balance journal ${"entryNo" in r && r.entryNo ? r.entryNo : ""} posted for ${info?.name}.`.replace("  ", " ") : `Stored balance of ${info?.name} set to ${r.newBalance.toFixed(2)}.`);
    } catch (e) { setErr(e instanceof Error ? e.message : "The change was not saved."); setBusy(false); }
  }
  return <FormDialog title="Fix opening balance" busy={busy} onClose={onClose} footer={<><Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={!valid || busy} onClick={() => void confirm()}>{busy ? "Saving…" : action === "post" ? "Post opening balance" : "Clear stored balance"}</Button></>}>
    {err ? <Alert tone="danger">{err}</Alert> : null}
    {!info && !err ? <p className="text-sm">Reading balances…</p> : null}
    {info ? <div className="space-y-3">
      <table className="w-full text-left text-sm"><tbody>
        <tr><th className="p-1">{who}</th><td className="p-1">{info.code ? `${info.code} · ` : ""}{info.name}</td></tr>
        <tr><th className="p-1">Stored balance</th><td className="p-1">{info.stored.toFixed(2)}</td></tr>
        <tr><th className="p-1">Live journal balance (tagged + document journals)</th><td className="p-1">{info.journal.toFixed(2)}</td></tr>
        <tr><th className="p-1">Difference</th><td className="p-1"><strong>{info.difference.toFixed(2)}</strong></td></tr>
      </tbody></table>
      <fieldset className="space-y-2"><legend className="text-sm font-semibold">What to do</legend>
        {postOffered ? <label className="flex items-start gap-2 text-sm"><input type="radio" name="party-fix" checked={action === "post"} disabled={!canPost} onChange={() => setAction("post")} /><span>Post opening balance journal: {debitParty ? `Dr ${side === "customer" ? "Accounts Receivable" : "Accounts Payable"} (${info.name}) / Cr Opening Balance Equity` : `Dr Opening Balance Equity / Cr ${side === "customer" ? "Accounts Receivable" : "Accounts Payable"} (${info.name})`}. The stored balance is kept.{!canPost ? " (needs Journals add permission)" : ""}</span></label> : <p className="text-sm">The document journals already match the stored balance, so no opening balance journal is needed.</p>}
        <label className="flex items-start gap-2 text-sm"><input type="radio" name="party-fix" checked={action === "clear"} disabled={!canClear} onChange={() => setAction("clear")} /><span>Clear stored balance to match journals (rounding or a wrong stored value). No journal is posted.{!canClear ? " (Admin only)" : ""}</span></label>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Amount"><Input type="number" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} /></Field>
        {action === "post" ? <Field label="Journal date"><Input type="date" value={date} onChange={e => setDate(e.target.value)} /></Field> : null}
      </div>
      {action === "clear" ? <Field label="Reason (required)"><Textarea value={reason} onChange={e => setReason(e.target.value)} rows={2} /></Field> : null}
      <p className="text-xs text-muted">{action === "post" ? `Journal balance becomes ${money(info.journal + (Number.isFinite(value) ? value : 0)).toFixed(2)}.` : `Stored balance becomes ${money(info.stored - (Number.isFinite(value) ? value : 0)).toFixed(2)}.`} The change is written to the Audit Trail. Closed (filed) tax periods are refused.</p>
    </div> : null}
  </FormDialog>;
}
