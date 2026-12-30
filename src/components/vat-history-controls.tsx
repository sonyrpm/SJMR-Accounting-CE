import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Field, Input, Select, Textarea } from "@/components/ui";
import { linkTaxReturnHistory, postTaxReturnAdjustment, type getTaxReturnWorkspace, type scanTaxReturnHistory } from "@/lib/server/tax-settlement";
import { formatCurrency as formatCompanyCurrency } from "@/lib/utils";
import { uaeReportCurrency } from "@/lib/tax/uae-only";
import { nid } from "@/lib/ids";

const formatCurrency = (amount: number | string) => formatCompanyCurrency(amount, uaeReportCurrency());

type Workspace=Awaited<ReturnType<typeof getTaxReturnWorkspace>>;
type History=Awaited<ReturnType<typeof scanTaxReturnHistory>>;
export function VatHistoryControls({workspace:w,history,authorityCode,from,to,settlementId,mode}:{workspace:Workspace;history?:History;authorityCode:string;from:string;to:string;settlementId:string;mode:"submission"|"payment"}) {
 const qc=useQueryClient();const [selected,setSelected]=useState(""),[ref,setRef]=useState(""),[filed,setFiled]=useState(""),[linkKind,setLinkKind]=useState<"submission"|"payment"|"adjustment">(mode);
 const [confirmed,setConfirmed]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 const [kind,setKind]=useState("ROUNDING"),[amount,setAmount]=useState(""),[account,setAccount]=useState(""),[date,setDate]=useState(w.today),[reason,setReason]=useState(""),[adjRef,setAdjRef]=useState(""),[verified,setVerified]=useState(false),[nonce,setNonce]=useState(nid);
 const s=w.settlements.find(s=>s.id===settlementId);
 useEffect(()=>{setSelected("");setConfirmed(false);},[authorityCode]);
 return <section className="my-4 space-y-3 rounded-lg border border-border p-3">
  <h3 className="font-semibold">FTA ledger and optional historical links</h3>
  <p className="text-xs text-muted">Historical journals are scanned every time this account is selected. Link a matching entry instead of submitting/paying it again. A date or amount alone cannot prove which tax period an old journal belongs to.</p>
  {!authorityCode?<p className="text-sm">Select the FTA account first.</p>:!history?<p className="text-sm">Scanning FTA history…</p>:<>
   <p className="text-sm">Current FTA ledger balance: <strong>{formatCurrency(history.balance)}</strong></p>
   <details><summary className="cursor-pointer text-sm font-medium">Review {history.rows.length} existing journal(s)</summary><div className="max-h-64 space-y-2 overflow-auto py-2">
    {history.rows.map(h=><div key={h.id} className="rounded border border-border p-2 text-xs"><p className="font-medium">Entry {h.entryNo} · {h.date} · {h.reference}</p><p>{h.narration}</p><p>Output Dr {h.output.toFixed(3)} · Input Cr {h.input.toFixed(3)} · FTA Cr/Dr {h.authority.toFixed(3)}</p>{h.linked?<p className="text-primary">Already linked: {h.linked}</p>:w.canManage&&["","Manual"].includes(h.source)&&<Button type="button" variant="secondary" className="mt-1 min-h-8 text-xs" onClick={()=>{setSelected(h.id);setRef(h.reference||`Historical entry ${h.entryNo}`);setFiled(h.authority.toFixed(2));setConfirmed(false);setError("");}}>Select existing entry {h.entryNo}</Button>}</div>)}
    {!history.rows.length&&<p>No FTA postings found in this account.</p>}
   </div></details>
  </>}
  {selected&&w.canManage&&<div className="space-y-3 border-t border-border pt-3">
   <h4 className="text-sm font-semibold">Link existing journal — no new accounting entry</h4>
   <Field label="Existing journal represents"><Select value={linkKind} onChange={e=>{setLinkKind(e.target.value as typeof linkKind);setConfirmed(false);}}><option value="submission">VAT submission / closing</option><option value="payment">FTA payment</option><option value="adjustment">Fine / rounding adjustment</option></Select></Field>
   {linkKind==='submission'?<><p className="text-xs">Return: {from} → {to}</p><Field label="Verified filed VAT net (AED, two decimals)"><Input type="number" step="0.01" value={filed} onChange={e=>setFiled(e.target.value)}/></Field><p className="text-xs text-muted">Use the actual EmaraTax filed amount. Original saved journal precision is retained. A different current draft amount does not create another tax liability.</p></>:<p className="text-xs">Linked return: {s?`${s.from} → ${s.to}`:'Select a saved return in the payment form below.'}</p>}
   {linkKind==='adjustment'&&<><Field label="Adjustment type"><Select value={kind} onChange={e=>setKind(e.target.value)}><option value="ROUNDING">Rounding reconciliation</option><option value="FINE">FTA assessed fine</option></Select></Field><Field label="Evidence and reason"><Textarea value={reason} onChange={e=>setReason(e.target.value)}/></Field></>}
   <Field label="Historical filing/payment reference"><Input maxLength={160} value={ref} onChange={e=>setRef(e.target.value)}/></Field>
   <label className="flex gap-2 text-xs"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>I verified this existing journal belongs to the selected return and has not been linked already.</label>
   <Button type="button" disabled={busy||!confirmed||!ref||(linkKind!=='submission'&&!s)} onClick={()=>{setBusy(true);setError("");setMessage("");void linkTaxReturnHistory({data:{voucherId:selected,authorityCode,kind:linkKind,from,to,settlementId,filedNet:Number(filed),reference:ref,confirmed,adjustmentKind:kind,reason}}).then(async()=>{setSelected("");setConfirmed(false);setMessage("Existing journal linked. No duplicate financial entry was posted.");await qc.invalidateQueries();}).catch(e=>setError(e instanceof Error?e.message:'Link failed.')).finally(()=>setBusy(false));}}>Link existing journal</Button>
  </div>}
  {mode==='payment'&&w.canManage&&<details className="border-t border-border pt-3"><summary className="cursor-pointer text-sm font-semibold">FTA fines and documented rounding adjustments</summary><div className="mt-3 space-y-3">
   {!s?<p className="text-sm text-danger">Select a submitted/linked return first.</p>:<>
    <p className="text-xs">Filed VAT {formatCurrency(s.filedNet)} · Book VAT liability {formatCurrency(s.net)} · Adjustments {formatCurrency(s.adjustments)}. Fines are separate expenses, not input VAT.</p>
    <Field label="Adjustment type"><Select value={kind} onChange={e=>{setKind(e.target.value);setVerified(false);}}><option value="ROUNDING">Verified rounding / precision reconciliation</option><option value="FINE">FTA assessed fine / penalty</option></Select></Field>
    <div className="grid gap-3 sm:grid-cols-2"><Field label="Historical adjustment date"><Input type="date" max={w.today} value={date} onChange={e=>setDate(e.target.value)}/></Field><Field label={kind==='FINE'?'Fine amount (positive)':'Liability adjustment (+ increase / − decrease)'}><Input type="number" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)}/></Field></div>
    <Field label={kind==='FINE'?'Fine expense account':'Rounding expense / income account'}><Select value={account} onChange={e=>setAccount(e.target.value)}><option value="">Select dedicated account</option>{w.adjustmentAccounts.filter(a=>kind!=='FINE'||a.type==='EXPENSE').map(a=><option key={a.id} value={a.code}>{a.code} · {a.name}</option>)}</Select></Field>
    <Field label="Assessment / reconciliation reference"><Input maxLength={160} value={adjRef} onChange={e=>setAdjRef(e.target.value)}/></Field><Field label="Evidence and reason (at least 15 characters)"><Textarea value={reason} onChange={e=>setReason(e.target.value)}/></Field>
    <p className="text-xs text-muted">A negative rounding amount debits FTA and credits the selected rounding account. A positive fine debits the fine expense and credits FTA. If the old FTA balance and filed amount already agree, do not adjust merely because the current VAT201 draft differs.</p>
    <label className="flex gap-2 text-xs"><input type="checkbox" checked={verified} onChange={e=>setVerified(e.target.checked)}/>{kind==='FINE'?'I verified this fine against an FTA assessment and it is not already posted.':'I verified that the filed tax was correct and this is only a documented books rounding difference, not tax actually underdeclared. An actual return error must be corrected through the applicable FTA process.'}</label>
    <Button type="button" disabled={busy||!verified||!account||!amount||reason.trim().length<15||!adjRef} onClick={()=>{setBusy(true);setError("");setMessage("");void postTaxReturnAdjustment({data:{requestId:nonce,settlementId,kind,date,amount:Number(amount),accountCode:account,reference:adjRef,reason,verified}}).then(async()=>{setNonce(nid());setVerified(false);setAmount("");setAdjRef("");setMessage("Adjustment journal posted. FTA due and KPI status refreshed.");await qc.invalidateQueries();}).catch(e=>setError(e instanceof Error?e.message:'Adjustment not posted.')).finally(()=>setBusy(false));}}>Post adjustment journal</Button>
   </>}
  </div></details>}
  {!w.canManage&&<p className="text-xs text-muted">An administrator must link historical journals and make corrections/adjustments.</p>}
  {message&&<p role="status" className="text-sm text-primary">{message}</p>}{error&&<Alert tone="danger">{error}</Alert>}
 </section>;
}
