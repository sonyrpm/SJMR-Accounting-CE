import type { Sql } from "@/lib/db";
import { asNum, asStr, withTx } from "@/lib/app-db";
import { AC, LIVE_VOUCHER_SQL, postJournalEntry, reversePostedJournal, type JournalLineInput } from "@/lib/journal";
import { money, moneyDecimals, historicalMoney } from "@/lib/money";
import { validDate, wallTime } from "@/lib/dashboard-reminders";
import { AE_SEED } from "@/lib/tax/packs/ae/seed";
import { writeAudit } from "@/lib/staff";
import type { Staff } from "@/lib/types";
import { ensureTaxReturnTables } from "../../desktop/feature-schema.mjs";

export const taxAdmin = (role: string) => role === "ADMIN" || role === "SUPERADMIN";
export function assertTaxAdmin(role: string) { if (!taxAdmin(role)) throw new Error("Only Admin or SuperAdmin can reconcile, adjust, edit or delete FTA journals."); }
export const taxDate = (v:unknown) => v instanceof Date ? v.toISOString().slice(0,10) : asStr(v).slice(0,10);
export function historicalDate(v:string) { if(!validDate(v)||v>wallTime(Date.now(),"Asia/Dubai").slice(0,10))throw new Error("Choose a valid historical date, no later than today.");return v; }
export const isTaxSource = (s:string) => ["TaxReturnSettlement","TaxReturnPayment","TaxReturnAdjustment"].includes(s);
export async function ftaBalance(sql:Sql,code:string) {
 const rows=await sql.query<{balance:number}>(`select coalesce(sum(l.credit-l.debit),0) as balance from voucher_lines l join vouchers v on v.id=l.voucher_id where l.account_code=$1 and ${LIVE_VOUCHER_SQL}`,[code]);return money(asNum(rows[0]?.balance));
}
export async function returnTotals(sql:Sql,id:string) {
 const p=await sql.query<{n:number}>("select coalesce(sum(amount),0) as n from tax_return_payments where settlement_id=$1 and voided_at is null",[id]);
 const a=await sql.query<{n:number}>("select coalesce(sum(amount),0) as n from tax_return_adjustments where settlement_id=$1 and voided_at is null",[id]);
 return {paid:money(asNum(p[0]?.n)),adjustments:money(asNum(a[0]?.n))};
}
export async function findTaxRecord(sql:Sql,journalId:string) {
 for(const [table,kind] of [["tax_return_settlements","submission"],["tax_return_payments","payment"],["tax_return_adjustments","adjustment"]] as const){
  const r=(await sql.query<Record<string,unknown>>(`select * from ${table} where journal_id=$1 and voided_at is null`,[journalId]))[0];if(r)return {table,kind,row:r};
 }return null;
}
export async function taxJournalFilter(sql:Sql, authorityParameter:string) {
 await ensureTaxReturnTables(sql);
 const name=AE_SEED.added.find(a=>a.name==="Federal Tax Authority - Payable")?.name||"";
 return {name, condition:`(
 coalesce(v.source_type,'') in ('TaxReturnSettlement','TaxReturnPayment','TaxReturnAdjustment')
 or (coalesce(v.source_type,'')='Manual' and coalesce(v.source_id,'') like 'VatDirectPayment:%')
 or exists(select 1 from tax_return_settlements s where s.journal_id=v.id)
 or exists(select 1 from tax_return_payments p where p.journal_id=v.id)
 or exists(select 1 from tax_return_adjustments a where a.journal_id=v.id)
 or (coalesce(v.source_type,'') in ('','Manual') and exists(select 1 from voucher_lines tl join accounts a on a.code=tl.account_code where tl.voucher_id=v.id and lower(trim(a.name))=lower(${authorityParameter}))))`};
}
export async function taxJournalIds(sql:Sql,ids:string[]) {
 if(!ids.length)return new Set<string>();
 const tax=await taxJournalFilter(sql,"$2");
 const rows=await sql.query<{id:string}>(`select distinct v.id from vouchers v where v.id=any($1::text[]) and ${tax.condition}`,[ids,tax.name]);
 return new Set(rows.map(r=>r.id));
}
export async function ftaHistory(sql:Sql,code:string) {
 const headers=await sql.query<Record<string,unknown>>(`select distinct v.* from vouchers v join voucher_lines l on l.voucher_id=v.id where l.account_code=$1 and ${LIVE_VOUCHER_SQL} order by v.voucher_date desc,v.entry_no desc`,[code]);
 const result=[];
 for(const v of headers){
  const lines=await sql.query<Record<string,unknown>>("select l.*,a.type,coalesce(a.account_kind,'') as account_kind from voucher_lines l left join accounts a on a.code=l.account_code where voucher_id=$1 order by debit desc,credit desc",[v.id]);
  const net=(c:string)=>lines.filter(l=>asStr(l.account_code)===c).reduce((n,l)=>n+asNum(l.credit)-asNum(l.debit),0);
  const tagged=await findTaxRecord(sql,asStr(v.id));
  const output=-net(AC.VAT_OUTPUT),input=net(AC.VAT_INPUT),authority=net(code);
  result.push({id:asStr(v.id),entryNo:asNum(v.entry_no),date:taxDate(v.voucher_date),reference:asStr(v.ref_no),narration:asStr(v.narration),source:asStr(v.source_type),output,input,authority,linked:tagged?.kind||"",lines:lines.map(l=>({code:asStr(l.account_code),name:asStr(l.account_name),debit:asNum(l.debit),credit:asNum(l.credit),type:asStr(l.type),accountKind:asStr(l.account_kind)}))});
 }return result;
}
export async function assertHistoryReviewed(sql:Sql,code:string,ack?:boolean,token?:string) {
 const history=(await ftaHistory(sql,code)).filter(h=>!h.linked&&!isTaxSource(h.source));
 const fingerprint=JSON.stringify(history.map(h=>[h.id,h.date,h.output,h.input,h.authority]));
 if(history.length&&(ack!==true||token!==fingerprint))throw new Error("Review the existing FTA ledger and link earlier journals before posting. Refresh history and explicitly confirm that none represents this transaction.");
 return {history,fingerprint};
}
type Edit = {id:string;date:string;refNo?:string;narration?:string;lines:Array<Omit<JournalLineInput,"partyType"> & {partyType?:string}>};
export async function correctTaxJournal(sql:Sql,staff:Staff,data:Edit,deleting=false,extraNote="") {
 assertTaxAdmin(staff.role);if(!deleting)historicalDate(data.date);
 return withTx(sql,async()=>{
  await sql.query("select id from settings where id='company' for update");
  const v=(await sql.query<Record<string,unknown>>("select * from vouchers where id=$1 for update",[data.id]))[0];
  if(!v||v.reversed_by||v.reversal_of||v.status==='REVERSED')throw new Error("This journal has changed, was deleted or is a reversal. Reload General Journal.");
  const record=await findTaxRecord(sql,data.id),r=record?.row;
  // Fix 958: the return of a General company has its own Undo; its journal clears several accounts and is never typed over
  if(r){const s=record!.kind==="submission"?r:(await sql.query<Record<string,unknown>>("select regime from tax_return_settlements where id=$1",[r.settlement_id]))[0];if(asStr(s?.regime)==="GEN")throw new Error("This journal belongs to a tax return. Undo the return or its payment in Reports > Tax > Tax return.");}
  const oldLines=await sql.query<Record<string,unknown>>("select * from voucher_lines where voucher_id=$1",[data.id]);
  let precision=moneyDecimals();for(const l of oldLines)for(const amount of [asNum(l.debit),asNum(l.credit)]){let p=0;while(p<6&&Math.abs(historicalMoney(amount,p)-amount)>1e-9)p++;precision=Math.max(precision,p);}
  let metadata:Record<string,unknown>={};
  if(record?.kind==="submission"){
   const children=await returnTotals(sql,asStr(r!.id));
   if(deleting&&(children.paid!==0||children.adjustments!==0||(await sql.query("select id from tax_return_payments where settlement_id=$1 and voided_at is null union all select id from tax_return_adjustments where settlement_id=$1 and voided_at is null",[r!.id])).length))throw new Error("Delete or reverse this return's payment and adjustment journals first.");
   if(!deleting){
    const out=asStr(r!.output_code),input=asStr(r!.input_code),authority=asStr(r!.authority_code);
    if(data.lines.some(l=>![out,input,authority].includes(l.code)))throw new Error("Keep the submission's input/output/FTA accounts. Use the Adjustments form for fines or rounding.");
    const value=(code:string)=>data.lines.filter(l=>l.code===code).reduce((n,l)=>n+asNum(l.credit)-asNum(l.debit),0);
    metadata={output:-value(out),input:value(input),net:value(authority)};
    if(asNum(metadata.net)+children.adjustments+1e-8<children.paid)throw new Error("The edited liability would be less than recorded payments. Correct the payment journals first.");
   }
  }else if(record&&!deleting){
   const authority=asStr(r!.authority_code),other=data.lines.filter(l=>l.code!==authority);
   if(data.lines.length!==2||other.length!==1)throw new Error("Keep one FTA line and one cash/bank or adjustment-account line.");
   const offset=(await sql.query<Record<string,unknown>>("select * from accounts where code=$1 and is_active=true",[other[0].code]))[0];
   if(!offset)throw new Error("Select an active offset account.");
   const liability=data.lines.filter(l=>l.code===authority).reduce((n,l)=>n+asNum(l.credit)-asNum(l.debit),0);
   if(record.kind==="payment"){
    if(!["bank","cash"].includes(asStr(offset.account_kind))&&![AC.BANK,AC.CASH].includes(other[0].code as typeof AC.BANK))throw new Error("A VAT payment must credit a cash or bank account.");
    const parent=(await sql.query<Record<string,unknown>>("select * from tax_return_settlements where id=$1 and voided_at is null",[r!.settlement_id]))[0];
    if(!parent||liability>=0)throw new Error("A payment needs an active submission and a debit to FTA.");
    const totals=await returnTotals(sql,asStr(parent.id));const available=Math.min(asNum(parent.net_amount)+totals.adjustments-totals.paid+asNum(r!.amount),await ftaBalance(sql,authority)+asNum(r!.amount));
    if(-liability>available+1e-8)throw new Error("Edited payment exceeds the remaining FTA liability.");
    metadata={amount:-liability,code:other[0].code};
   }else{
    if(!["EXPENSE","REVENUE"].includes(asStr(offset.type))||(r!.kind==='FINE'&&(offset.type!=='EXPENSE'||liability<=0)))throw new Error("Use an expense account for fines, or an expense/revenue rounding account.");
    if(r!.kind==='ROUNDING'){
     const parent=(await sql.query<Record<string,unknown>>("select * from tax_return_settlements where id=$1 and voided_at is null",[r!.settlement_id]))[0];
     const booked=(await sql.query<{n:number}>("select coalesce(sum(amount),0) as n from tax_return_adjustments where settlement_id=$1 and kind='ROUNDING' and voided_at is null and id<>$2",[r!.settlement_id,r!.id]))[0];
     const gap=parent?money(asNum(parent.filed_net??parent.net_amount)-asNum(parent.net_amount)-asNum(booked?.n)):0;
     if(!parent||!gap||Math.abs(liability-gap)>1e-8)throw new Error("Rounding must equal the documented difference between the filed return and its booked liability.");
    }
    metadata={amount:liability,code:other[0].code};
   }
  }
  if(!deleting){
   if(!String(data.refNo||'').trim()&&record)throw new Error("A VAT journal reference is required.");
   for(const l of data.lines){if(!Number.isFinite(l.debit??0)||!Number.isFinite(l.credit??0)||(l.debit||0)<0||(l.credit||0)<0||((l.debit||0)>0&&(l.credit||0)>0)||Math.abs(historicalMoney(l.debit||0,precision)-(l.debit||0))>1e-8||Math.abs(historicalMoney(l.credit||0,precision)-(l.credit||0))>1e-8||l.partyType||l.partyId||l.jobId)throw new Error("Use valid journal amounts at the original precision, without party or job allocations.");}
  }
  await reversePostedJournal(sql,data.id);
  let posted:{id:string;entryNo:number}|null=null;
  if(!deleting)posted=await postJournalEntry(sql,{date:data.date,voucherType:record?.kind==='payment'||asStr(v.source_id).startsWith('VatDirectPayment:')?'PAYMENT':'JOURNAL',refNo:data.refNo,narration:data.narration,sourceType:record?record.kind==='submission'?'TaxReturnSettlement':record.kind==='payment'?'TaxReturnPayment':'TaxReturnAdjustment':asStr(v.source_type)||'Manual',sourceId:record?asStr(r!.id):asStr(v.source_id)||data.id,createdBy:staff.user_id,historicalPrecision:precision,lines:data.lines.map(l=>({...l,partyType:"" as const}))});
  if(posted && v.jv_no) await sql.query("update vouchers set jv_no=$1 where id=$2",[v.jv_no,posted.id]);
  if(record){
   if(deleting)await sql.query(`update ${record.table} set voided_at=now(),revision=revision+1 where id=$1`,[r!.id]);
   else if(record.kind==='submission')await sql.query("update tax_return_settlements set journal_id=$1,posting_date=$2,reference=$3,output_amount=$4,input_amount=$5,net_amount=$6,revision=revision+1 where id=$7",[posted!.id,data.date,data.refNo,metadata.output,metadata.input,metadata.net,r!.id]);
   else await sql.query(`update ${record.table} set journal_id=$1,${record.kind==='payment'?'payment_date':'posting_date'}=$2,reference=$3,amount=$4,account_code=$5,revision=revision+1 where id=$6`,[posted!.id,data.date,data.refNo,metadata.amount,metadata.code,r!.id]);
   if(record.kind==='submission'){
    const key=`${taxDate(r!.from_date)}_${taxDate(r!.to_date)}`;
    if(deleting)await sql.query("update dashboard_vat_submissions set revoked_at=now() where period_key=$1",[key]);
    else await sql.query("update dashboard_vat_submissions set reference=$1,net_amount=$2 where period_key=$3",[data.refNo,metadata.net,key]);
   }
  }
  await writeAudit(sql,staff,{action:deleting?'DELETE_FTA_JOURNAL':'EDIT_FTA_JOURNAL',entityType:'Voucher',entityId:data.id,oldData:{voucher:v,lines:oldLines,record:r},newData:{replacement:posted,metadata,date:data.date,reference:data.refNo},notes:'Original and exact-precision reversal retained; linked VAT records updated atomically.'+extraNote});
  return deleting?{ok:true}:{id:posted!.id,entryNo:posted!.entryNo,jvNo:asStr(v.jv_no)};
 });
}
