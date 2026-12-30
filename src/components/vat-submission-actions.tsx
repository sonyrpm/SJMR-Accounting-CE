import { VatHistoryControls } from "@/components/vat-history-controls";
import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Field, Input, Select } from "@/components/ui";
import { DocRefLink } from "@/components/doc-ref-link";
import { getTaxReturnWorkspace, previewTaxReturnSubmission, postTaxReturnSubmission, postTaxReturnPayment, scanTaxReturnHistory } from "@/lib/server/tax-settlement";
import { formatCurrency as formatCompanyCurrency, formatDate } from "@/lib/utils";
import { uaeReportCurrency } from "@/lib/tax/uae-only";
import { nid } from "@/lib/ids";

const formatCurrency = (amount: number | string) => formatCompanyCurrency(amount, uaeReportCurrency());

type Mode = "submission" | "payment";
export function VatSubmissionActions({from,to,compact=false,showSubmission=true,showPayment=true}:{from:string;to:string;compact?:boolean;showSubmission?:boolean;showPayment?:boolean}) {
  const [mode,setMode]=useState<Mode|null>(null);
  return <div className="no-print flex flex-wrap gap-2">
    {showSubmission&&<Button type="button" className={compact?"min-h-8 px-2 text-xs":""} onClick={()=>setMode("submission")}>VAT submission</Button>}
    {showPayment&&<Button type="button" variant="secondary" className={compact?"min-h-8 px-2 text-xs":""} onClick={()=>setMode("payment")}>{"VAT payment"}</Button>}
    {mode && <TaxReturnForm key={mode} mode={mode} from={from} to={to} close={()=>setMode(null)} />}
  </div>;
}
function TaxReturnForm({mode,from:initialFrom,to:initialTo,close}:{mode:Mode;from:string;to:string;close:()=>void}) {
  const qc=useQueryClient();
  const q=useQuery({queryKey:["tax-return-workspace"],queryFn:()=>getTaxReturnWorkspace(),staleTime:0,refetchOnWindowFocus:false});
  const [from,setFrom]=useState(initialFrom),[to,setTo]=useState(initialTo),[date,setDate]=useState("");
  const [authority,setAuthority]=useState(""),[settlementId,setSettlementId]=useState(""),[fund,setFund]=useState("");
  const [reference,setReference]=useState(""),[amount,setAmount]=useState("");
  const [advanced,setAdvanced]=useState(false),[historicalId,setHistoricalId]=useState("");
  const [historyReviewed,setHistoryReviewed]=useState(false),[historyReason,setHistoryReason]=useState(""),[filedNet,setFiledNet]=useState(""),[filedEdited,setFiledEdited]=useState(false);
  const [amountEdited,setAmountEdited]=useState(false),[advance,setAdvance]=useState(false);
  const [amountKey,setAmountKey]=useState("");
  const [busy,setBusy]=useState(false),[error,setError]=useState(""),[success,setSuccess]=useState<{id:string;journalId:string}|null>(null);
  const [requestId]=useState(nid);
  useEffect(()=>{
    if(q.data){
      setDate(d=>d||q.data.today);setAuthority(a=>a||q.data.defaultAuthority);
      setSettlementId(id=>id||q.data.settlements.find(s=>s.from===initialFrom&&s.to===initialTo)?.id||"");
    }
  },[q.data,initialFrom,initialTo]);
  const p=useQuery({queryKey:["tax-return-preview",from,to,date,authority],queryFn:()=>previewTaxReturnSubmission({data:{from,to,date,authorityCode:authority}}),enabled:mode==="submission"&&Boolean(q.data&&authority&&date&&from&&to)&&!success,refetchOnWindowFocus:false,retry:false,staleTime:0});
  const s=q.data?.settlements.find(r=>r.id===settlementId);
  const ledger=q.data?.balances.find(b=>b.code===(s?.authorityCode||authority))?.amount||0;
  const due=s?Math.max(0,Math.min(s.net+s.adjustments-s.paid,ledger)):Math.max(0,ledger);
  const scanCode=mode==="submission"?authority:s?.authorityCode||authority;
  const history=useQuery({queryKey:["tax-return-history",scanCode],queryFn:()=>scanTaxReturnHistory({data:{authorityCode:scanCode}}),enabled:Boolean(scanCode)&&(mode==="payment"||advanced),retry:false,refetchOnWindowFocus:false});
  const historical=history.data?.rows.filter(h=>!h.linked&&["","Manual"].includes(h.source)&&h.isClosing)||[];
  const selectedHistorical=historical.find(h=>h.id===historicalId);
  const suggested=selectedHistorical?Math.max(0,Math.min(selectedHistorical.authority,ledger)):due;
  const decimals=q.data?.decimals??2;
  useEffect(()=>{setHistoryReviewed(false);},[p.data?.historyToken,scanCode]);
  useEffect(()=>{if(p.data){setFiledNet(String(p.data.report.a7));setFiledEdited(false);}},[p.data]);
  useEffect(()=>{
    const key=`${scanCode}|${settlementId}|${historicalId}`;
    if(key!==amountKey){setAmountKey(key);setAmountEdited(false);setAdvance(false);setAmount(suggested.toFixed(decimals));}
    else if(!amountEdited)setAmount(suggested.toFixed(decimals));
  },[scanCode,settlementId,historicalId,suggested,amountEdited,decimals,amountKey]);
  const needsAdvance=!s&&!selectedHistorical&&Number(amount)>Math.max(0,ledger)+1e-9;
  const reset=()=>{setError("");};
  const submit=async()=>{
    setBusy(true);setError("");
    try {
      const result=mode==="submission"
        ? await postTaxReturnSubmission({data:{requestId,from,to,date,authorityCode:authority,reference,snapshot:p.data?.snapshot||"",confirmed:true,historyReviewed,historyToken:p.data?.historyToken,historyReason,filedNet:filedEdited?Number(filedNet):undefined}})
        : await postTaxReturnPayment({data:{requestId,settlementId,authorityCode:scanCode,historicalJournalId:historicalId||undefined,date,amount:Number(amount),accountCode:fund,reference,confirmed:true,advance:needsAdvance&&advance}});
      setSuccess(result);
      await qc.invalidateQueries();
    }catch(e){setError(e instanceof Error?e.message:"Nothing was posted. Refresh and try again.");}
    finally{setBusy(false);}
  };
  return <Dialog.Root open onOpenChange={open=>{if(!open&&!busy)close();}}><Dialog.Portal>
    <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/50" />
    <Dialog.Content onEscapeKeyDown={e=>{if(busy)e.preventDefault();}} onInteractOutside={e=>{if(busy)e.preventDefault();}} className="no-print fixed left-1/2 top-1/2 z-[101] max-h-[90dvh] w-[calc(100%-2rem)] max-w-3xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl border border-border bg-surface p-5 shadow-xl">
      <div className="flex items-start justify-between gap-3"><Dialog.Title className="text-lg font-semibold">{mode==="submission"?"VAT submission":"VAT payment"}</Dialog.Title><Dialog.Close asChild><Button type="button" variant="ghost" disabled={busy}>Close</Button></Dialog.Close></div>
      <Dialog.Description className="my-3 text-sm text-muted">{mode==="submission"?"Review the VAT201 amounts, date and reference, then post the VAT closing journal. Ledger differences are shown for information.":"Choose the FTA account, an optional return or historical closing journal, and the cash / bank account. Enter the payment and post its journal."} SJMR does not file the return or transfer money.</Dialog.Description>
      <a className="text-sm text-primary underline" href="https://eservices.tax.gov.ae/" target="_blank" rel="noreferrer">Open EmaraTax</a>
      {q.isPending?<p className="mt-4">Loading company VAT records…</p>:q.isError?<Alert tone="danger">{q.error.message}<Button type="button" variant="ghost" onClick={()=>{void q.refetch();}}>Retry</Button></Alert>:q.data&&<>
        {!q.data.canPost&&<Alert tone="danger">Reports edit permission is required to post these journals.</Alert>}
        {success?<div role="status" className="my-4 space-y-2"><h3 className="font-semibold">{mode==="submission"?"VAT submission recorded":"VAT payment recorded"}</h3>{success.journalId?<p>Journal: <DocRefLink kind="Journal" id={success.journalId} no="Open posted journal" /></p>:<p>Nil return recorded. No zero-value journal was created.</p>}<p className="text-sm text-muted">The saved amounts and references are retained in history. An administrator can correct these journals from General Journal; linked records and KPI statuses stay synchronized.</p></div>:<form className="mt-4 space-y-4" onSubmit={e=>{e.preventDefault();if(!busy)void submit();}}>
          <fieldset disabled={busy} className="space-y-4">
            {mode==="submission"?<>
              <div className="grid gap-3 sm:grid-cols-3"><Field label="Return from"><Input type="date" required value={from} onChange={e=>{setFrom(e.target.value);reset();}} /></Field><Field label="Return to"><Input type="date" required value={to} onChange={e=>{setTo(e.target.value);reset();}} /></Field><Field label="Submission / journal date"><Input type="date" required max={q.data.today} value={date} onChange={e=>{setDate(e.target.value);reset();}} /></Field></div>
              <Field label="FTA payable account"><Select aria-label="FTA payable account" required value={authority} onChange={e=>{setAuthority(e.target.value);reset();}}><option value="">Select FTA payable account</option>{q.data.authorities.map(a=><option key={a.id} value={a.code}>{a.code} · {a.name}</option>)}</Select></Field>
              <p className="text-xs text-muted">Use the separate Federal Tax Authority - Payable account. Sales VAT and purchase VAT accounts cannot be used here.</p>
              {p.isFetching?<p role="status" className="text-sm">Refreshing VAT201 and ledger amounts…</p>:p.isError?<Alert tone="danger">{p.error.message}</Alert>:p.data&&<>
                <div className="grid gap-3 rounded-lg bg-sunken p-3 sm:grid-cols-3"><div><p className="text-xs text-muted">Sales / output VAT · Box 12</p><p className="font-semibold">{formatCurrency(p.data.report.a5)}</p></div><div><p className="text-xs text-muted">Recoverable purchase / input VAT · Box 13</p><p className="font-semibold">{formatCurrency(p.data.report.a6)}</p></div><div><p className="text-xs text-muted">{p.data.report.a7<0?"VAT credit / reclaimable":"Net payable VAT · Box 14"}</p><p className="font-semibold">{formatCurrency(p.data.report.a7)}</p></div></div>
                <p className="text-xs text-muted">{p.data.report.company.company_name} · TRN {p.data.report.company.vat_trn}. Period ledger: output {formatCurrency(p.data.outputGl)}, input {formatCurrency(p.data.inputGl)}.</p>
                {p.data.warnings.map(b=><Alert key={b} tone="warn">{b}</Alert>)}
                {p.data.blockers.map(b=><Alert key={b} tone="danger">{b}</Alert>)}
                {(p.data.history?.length??0)>0&&<div className="space-y-2 rounded-lg border border-border p-3 text-sm"><p className="font-medium">Possible earlier settlement of this return</p>{p.data.history?.map(h=><p key={h.id} className="text-xs">Entry {h.entryNo} · {h.date} · {h.reference} · FTA {formatCurrency(h.authority)}</p>)}<p className="text-xs text-muted">Link the matching entry from the optional historical section below instead of posting again.</p><Field label="Why none of these settles this return (15+ characters)"><Input minLength={15} required value={historyReason} onChange={e=>setHistoryReason(e.target.value)} /></Field><label className="flex gap-2"><input type="checkbox" required checked={historyReviewed} onChange={e=>setHistoryReviewed(e.target.checked)} />I reviewed these FTA journals; none of them settles this return.</label></div>}
                <JournalPreview lines={p.data.lines} accounts={q.data.authorities} />
                <p className="text-xs text-muted">Reverse-charge tax and notes are included through the existing VAT201 totals. Boxes requiring manual FTA review remain your responsibility. A negative net creates a debit balance on the FTA control account; it does not request a refund.</p>
              </>}
              <details><summary className="cursor-pointer text-sm">Filed amount (optional reconciliation detail)</summary><Field label="Verified filed VAT net (AED)"><Input type="number" step="0.01" required value={filedNet} onChange={e=>{setFiledNet(e.target.value);setFiledEdited(true);}}/></Field>
              <p className="text-xs text-muted">The filed amount is stored separately. It does not change this journal or automatically write off a difference.</p>
              </details>
              <Field label="EmaraTax submission reference"><Input required maxLength={160} value={reference} onChange={e=>setReference(e.target.value)} /></Field>
            </>:<>
              <Field label="FTA payable account"><Select aria-label="FTA payable account" required value={scanCode} onChange={e=>{setAuthority(e.target.value);setSettlementId("");setHistoricalId("");reset();}}><option value="">Select FTA payable account</option>{q.data.authorities.map(a=><option key={a.id} value={a.code}>{a.code} · {a.name}</option>)}</Select></Field>
              <Field label="Submitted return / historical closing (optional)"><Select aria-label="Submitted return" value={historicalId?`history:${historicalId}`:settlementId} onChange={e=>{const value=e.target.value;setHistoricalId(value.startsWith("history:")?value.slice(8):"");setSettlementId(value.startsWith("history:")?"":value);reset();}}><option value="">Direct FTA payment — no return link needed</option>{q.data.settlements.filter(r=>r.authorityCode===scanCode).map(r=><option key={r.id} value={r.id}>{r.from} → {r.to} · {r.reference}</option>)}{historical.map(h=><option key={h.id} value={`history:${h.id}`}>Historical entry {h.entryNo} · {h.date} · {formatCurrency(h.authority)}</option>)}</Select></Field>
              {!s&&<p className="text-sm">FTA ledger balance: {formatCurrency(ledger)}.{selectedHistorical?` Selected historical closing: ${formatCurrency(selectedHistorical.authority)}. Its submission journal will not be posted again.`:" The payment posts directly to this FTA account."}</p>}
              {history.isFetching&&<p className="text-xs text-muted">Checking historical closing journals…</p>}
              {history.isError&&<p className="text-xs text-muted">Historical choices could not be loaded. You can still post a direct FTA payment.</p>}
              {s&&<><div className="grid gap-3 rounded-lg bg-sunken p-3 sm:grid-cols-3"><div><p className="text-xs text-muted">Filed net VAT</p><p>{formatCurrency(s.filedNet)}</p></div><div><p className="text-xs text-muted">Recorded payments for return</p><p>{formatCurrency(s.paid)}</p></div><div><p className="text-xs text-muted">Available to pay</p><p className="font-semibold">{formatCurrency(due)}</p></div></div><p className="text-xs text-muted">FTA ledger balance: {formatCurrency(ledger)}. Available amount is capped by the return balance and the FTA control account after earlier credits and payments. Historical dates can precede the submission journal, for example an actual advance payment; this may show a debit FTA balance before the closing date.</p></>}
              <div className="grid gap-3 sm:grid-cols-2"><Field label="Payment / journal date"><Input type="date" required max={q.data.today} value={date} onChange={e=>{setDate(e.target.value);reset();}} /></Field><Field label="Payment amount"><Input type="number" required step={10**-decimals} min={10**-decimals} max={s?due:undefined} value={amount} onChange={e=>{setAmount(e.target.value);setAmountEdited(true);reset();}} /></Field></div>
              {needsAdvance&&<label className="flex gap-2 text-sm"><input type="checkbox" checked={advance} onChange={e=>setAdvance(e.target.checked)} />This amount exceeds the FTA ledger balance ({formatCurrency(ledger)}). I confirm it is an advance payment to FTA.</label>}
              <Field label="Pay from cash / bank account"><Select aria-label="Pay from cash / bank account" required value={fund} onChange={e=>{setFund(e.target.value);reset();}}><option value="">Select cash or bank account</option>{q.data.funds.map(a=><option key={a.id} value={a.code}>{a.code} · {a.name}</option>)}</Select></Field>
              {scanCode&&fund&&Number(amount)>0&&<JournalPreview lines={[{code:scanCode,debit:Number(amount),credit:0},{code:fund,debit:0,credit:Number(amount)}]} accounts={[...q.data.authorities,...q.data.funds]} />}
              <Field label="EmaraTax payment / bank transfer reference"><Input required maxLength={160} value={reference} onChange={e=>setReference(e.target.value)} /></Field>
              <p className="text-xs text-muted">For GIBAN transfers include the unique payment reference generated by EmaraTax in the actual bank transfer. Record that reference here for reconciliation.</p>
            </>}
            {error&&<Alert tone="danger">{error}</Alert>}
            <div className="flex flex-wrap gap-2"><Button type="submit" disabled={!q.data.canPost||busy||(mode==="submission"?(!p.data||p.isFetching||p.isError||p.data.blockers.length>0||((p.data.history?.length??0)>0&&(!historyReviewed||historyReason.trim().length<15))):(!scanCode||!fund||!Number.isFinite(Number(amount))||Number(amount)<=0||Boolean(s&&(due<=0||Number(amount)>due))||(needsAdvance&&!advance)))}>{busy?"Posting…":mode==="submission"?"Post journal":"Pay · post journal"}</Button><Button type="button" variant="secondary" disabled={busy} onClick={()=>{reset();void q.refetch();if(advanced||mode==="payment")void history.refetch();if(mode==="submission")void p.refetch();}}>Refresh amounts</Button></div>
          </fieldset>
        </form>}
        <details className="mt-5" onToggle={e=>setAdvanced(e.currentTarget.open)}><summary className="cursor-pointer text-sm font-semibold">Optional: historical links, fines and rounding</summary>{advanced&&history.isError&&<p className="text-sm">Historical records could not be loaded. Posting is still available above.</p>}{advanced&&!history.isError&&<VatHistoryControls workspace={q.data} history={history.data} authorityCode={scanCode} from={from} to={to} settlementId={settlementId} mode={mode}/>}</details>
        <details className="mt-5 border-t border-border pt-3"><summary className="cursor-pointer text-sm font-semibold">Submission, payment and adjustment history</summary><div className="mt-3 max-h-72 space-y-3 overflow-auto text-sm">
          {q.data.settlements.map(r=><div key={r.id} className="rounded border border-border p-2"><p className="font-medium">{formatDate(r.from)} – {formatDate(r.to)} · {r.reference}</p><p>Submitted {formatDate(r.date)} · filed {formatCurrency(r.filedNet)} · book VAT {formatCurrency(r.net)} · adjustments {formatCurrency(r.adjustments)} · recorded payments {formatCurrency(r.paid)}</p>{r.journalId?<DocRefLink kind="Journal" id={r.journalId} no="Submission journal" />:<span>Nil return</span>}{q.data.payments.filter(x=>x.settlementId===r.id).map(x=><p key={x.id} className="mt-1 text-xs">{formatDate(x.date)} · {formatCurrency(x.amount)} · {x.accountCode} · {x.reference} · <DocRefLink kind="Journal" id={x.journalId} no="Payment journal" /></p>)}{q.data.adjustments.filter(x=>x.settlementId===r.id).map(x=><p key={x.id} className="mt-1 text-xs">{formatDate(x.date)} · {x.kind} · {formatCurrency(x.amount)} · {x.accountCode} · {x.reference} · {x.reason} · <DocRefLink kind="Journal" id={x.journalId} no="Adjustment journal" /></p>)}</div>)}
          {!q.data.settlements.length&&<p>No posted or linked submissions yet.</p>}
          <p className="text-xs text-muted">An administrator can edit or delete the accounting journal from General Journal; linked records and statuses update automatically. Corrections retain the original and a reversal. Actual FTA amendments remain external; changing a dashboard marker does not reverse a journal.</p>
        </div></details>
      </>}
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}
function JournalPreview({lines,accounts}:{lines:{code:string;debit?:number;credit?:number}[];accounts:{code:string;name:string}[]}) {
  return <div className="overflow-x-auto"><table className="w-full text-sm"><caption className="mb-1 text-left font-medium">Journal preview</caption><thead><tr className="border-b border-border text-left"><th>Account</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr></thead><tbody>{lines.map((l,i)=><tr key={`${l.code}-${i}`}><td className="py-1">{l.code} {accounts.find(a=>a.code===l.code)?.name||""}</td><td className="text-right tabular-nums">{formatCurrency(l.debit||0)}</td><td className="text-right tabular-nums">{formatCurrency(l.credit||0)}</td></tr>)}</tbody></table>{!lines.length&&<p className="text-xs text-muted">Nil amounts: save the submission record without a zero-value journal.</p>}</div>;
}
