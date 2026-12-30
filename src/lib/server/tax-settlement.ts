import { assertTaxAdmin, taxAdmin, ftaHistory, returnTotals, ftaBalance, historicalDate, taxDate } from "@/lib/tax-return-records";
import { createLocalFn as createServerFn } from "@/lib/local-fn";
import { authMiddleware } from "@/lib/auth/middleware";
import { appSql, asNum, asStr, withTx } from "@/lib/app-db";
import { requireModule, writeAudit } from "@/lib/staff";
import { hasPerm } from "@/lib/permissions";
import { assertUaeBooks } from "@/lib/tax/uae-only";
import { activeRegime } from "@/lib/tax/meta";
import { AE_SEED } from "@/lib/tax/packs/ae/seed";
import { AC, LIVE_VOUCHER_SQL, postJournalEntry, type JournalLineInput } from "@/lib/journal";
import { knownAccountKind } from "@/lib/account-kind";
import { money, moneyHalfUnit, historicalMoney, moneyDecimals } from "@/lib/money";
import { validDate, wallTime } from "@/lib/dashboard-reminders";
import { ensureTaxReturnTables } from "../../../desktop/feature-schema.mjs";
import { vat201Report } from "./vat201";

type Sql = Awaited<ReturnType<typeof appSql>>;
type Account = { id: string; code: string; name: string; type: string; is_active: boolean; account_kind: string };
type Period = { from: string; to: string; authorityCode: string; date: string };
type Submission = Period & { requestId: string; reference: string; snapshot: string; confirmed: boolean; noPriorJournal: boolean; historyReviewed?: boolean; historyToken?: string; historyReason?: string; filedNet?: number };
type Payment = { requestId: string; settlementId?: string; authorityCode?: string; historicalJournalId?: string; date: string; amount: number; accountCode: string; reference: string; confirmed: boolean; advance?: boolean; historyReviewed?: boolean; historyToken?: string };
const today = () => wallTime(Date.now(), "Asia/Dubai").slice(0, 10);
const dateText = (v: unknown) => v instanceof Date ? v.toISOString().slice(0,10) : asStr(v).slice(0,10);
function date(value: string) { if (!validDate(value)) throw new Error("Choose a valid date."); return value; }
function reference(value: string) {
  const s = String(value || "").trim();
  if (!s || s.length > 160) throw new Error("Enter the EmaraTax / bank reference (up to 160 characters).");
  return s;
}
function requestId(value: string) {
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(String(value || ""))) throw new Error("Reopen the form before posting.");
  return value;
}
async function requireTaxBooks(user: string, action: "view" | "edit") {
  const sql = await appSql();
  const staff = await requireModule(sql, user, "reports", action);
  assertUaeBooks("VAT submission and payment journals");
  await ensureTaxReturnTables(sql);
  return { sql, staff };
}
async function accounts(sql: Sql) {
  return sql.query<Account>("select id,code,name,type,is_active,coalesce(account_kind,'') as account_kind from accounts order by code");
}
function authorityAccount(all: Account[], code: string) {
  const a = all.find(r => r.code === code && r.is_active && r.type === "LIABILITY");
  if (!a || a.code === AC.VAT_INPUT || a.code === AC.VAT_OUTPUT || a.code === AC.AP) throw new Error("Choose a separate active FTA payable liability account.");
  return a;
}
function signLine(code: string, debit: number): JournalLineInput {
  return { code, debit: debit > 0 ? money(debit) : 0, credit: debit < 0 ? money(-debit) : 0 };
}
async function balance(sql: Sql, code: string, until: string) {
  const rows = await sql.query<{ balance: number }>(`select coalesce(sum(l.credit-l.debit),0) as balance from voucher_lines l join vouchers v on v.id=l.voucher_id where l.account_code=$1 and v.voucher_date <= $2 and ${LIVE_VOUCHER_SQL}`, [code, until]);
  return money(asNum(rows[0]?.balance));
}
async function settlementRows(sql: Sql) {
  return sql.query<Record<string, unknown>>(`select s.*, coalesce((select sum(p.amount) from tax_return_payments p where p.settlement_id=s.id and p.voided_at is null),0) as paid from tax_return_settlements s where s.voided_at is null order by s.to_date desc, s.created_at desc`);
}
/** Shared by the report workspace and dashboard; no second payment ledger is maintained. */
export async function taxReturnStatus(sql: Sql, from: string, to: string, until: string) {
  const row = (await sql.query<Record<string,unknown>>(`select s.*, coalesce((select sum(p.amount) from tax_return_payments p where p.settlement_id=s.id and p.voided_at is null),0) as paid from tax_return_settlements s where s.voided_at is null and s.regime=$1 and s.from_date=$2 and s.to_date=$3`,[activeRegime(),from,to]))[0];
  if (!row) return null;
  const baseNet=money(asNum(row.net_amount)),paid=money(asNum(row.paid));
  const adjustments=(await returnTotals(sql,asStr(row.id))).adjustments;
  const net=money(baseNet+adjustments);
  let comparisonNet=baseNet;try{const snapshot=JSON.parse(asStr(row.snapshot));comparisonNet=asNum(snapshot.currentReportNet ?? snapshot.report?.a7 ?? baseNet);}catch{/* legacy/invalid snapshot: compare with the booked net */}
  const remaining=money(Math.max(0,net-paid));
  const ledger=await balance(sql,asStr(row.authority_code),until);
  const due=money(Math.max(0,Math.min(remaining,ledger)));
  const credit=money(Math.max(0,paid-net));
  const status=paid>0&&credit>0?"Paid · credit balance":net<0?"VAT credit":net===0?"Nil return":remaining===0?"Paid":due===0?"No cash due · credit / other payments":paid>0?"Partly paid":"Submitted · Unpaid";
  return { id:asStr(row.id), journalId:asStr(row.journal_id), reference:asStr(row.reference), date:dateText(row.posting_date), net:baseNet, filedNet:row.filed_net==null?baseNet:asNum(row.filed_net), comparisonNet, adjustments, totalDue:net, paid, due, remaining, credit, ledger, status, origin:asStr(row.record_origin) };
}
async function preview(sql: Sql, p: Period) {
  date(p.from); date(p.to); date(p.date);
  if (p.from > p.to) throw new Error("Choose a valid return period.");
  const all = await accounts(sql);
  const authority = authorityAccount(all, p.authorityCode);
  for (const code of [AC.VAT_OUTPUT, AC.VAT_INPUT]) if (!all.some(a => a.code === code && a.is_active)) throw new Error("An input/output tax account is missing or inactive.");
  const report = await vat201Report({ data: { from: p.from, to: p.to } });
  const rows = await sql.query<{ code: string; amount: number }>(`select l.account_code as code, sum(l.credit-l.debit) as amount from voucher_lines l join vouchers v on v.id=l.voucher_id where l.account_code in ($1,$2) and v.voucher_date between $3 and $4 and ${LIVE_VOUCHER_SQL} and coalesce(v.source_type,'') not in ('TaxReturnSettlement','TaxReturnPayment') group by l.account_code`, [AC.VAT_OUTPUT, AC.VAT_INPUT, p.from, p.to]);
  const outputGl = money(asNum(rows.find(r => r.code === AC.VAT_OUTPUT)?.amount));
  const inputGl = money(-asNum(rows.find(r => r.code === AC.VAT_INPUT)?.amount));
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (report.review.length) warnings.push("VAT201 has documents needing review. Check the report before posting this journal.");
  if (Math.abs(money(outputGl-report.a5)) >= moneyHalfUnit() || Math.abs(money(inputGl-report.a6)) >= moneyHalfUnit()) warnings.push("VAT201 does not reconcile with the period's input/output ledger. Review manual entries, opening balances and tax documents first.");
  if (p.to >= today()) blockers.push("Select a completed return period.");
  if (p.date > today()) blockers.push("Choose a historical posting date, no later than today.");
  const overlap = await sql.query<{ id: string }>("select id from tax_return_settlements where voided_at is null and regime=$1 and from_date <= $2 and to_date >= $3", [activeRegime(),p.to,p.from]);
  if (overlap.length) blockers.push("This period overlaps an already posted submission. Open its saved record; no second journal will be posted.");
  // Unlinked manual VAT closing journals dated in this period, or matching its Box 14 net, may already settle this return.
  const history = (await ftaHistory(sql,authority.code)).filter(h=>!h.linked&&["","Manual"].includes(h.source)&&h.lines.length>1&&h.lines.every(l=>[AC.VAT_OUTPUT,AC.VAT_INPUT,authority.code].includes(l.code))&&Math.abs(h.output-h.input-h.authority)<1e-7&&((h.date>=p.from&&h.date<=p.to)||Math.abs(h.authority-report.a7)<=0.011));
  const historyToken = JSON.stringify(history.map(h=>[h.id,h.date,h.output,h.input,h.authority]));
  if (history.length) warnings.push("An unlinked FTA closing journal dated in this period or matching this Box 14 net already exists. Link it from the history section instead of posting again, or confirm why it belongs to another return.");
  const snapshot = JSON.stringify({ historyToken, from:p.from,to:p.to,date:p.date,authority:authority.code,output:AC.VAT_OUTPUT,input:AC.VAT_INPUT,report,outputGl,inputGl });
  const lines = [signLine(AC.VAT_OUTPUT,report.a5),signLine(AC.VAT_INPUT,-report.a6),signLine(authority.code,-money(report.a5-report.a6))].filter(l => asNum(l.debit)+asNum(l.credit) >= moneyHalfUnit());
  return { report, outputGl, inputGl, authority, snapshot, lines, blockers, warnings, history, historyToken };
}

export const getTaxReturnWorkspace = createServerFn({ method:"GET",name:"tax-settlement.getTaxReturnWorkspace" })
  .middleware([authMiddleware]).handler(async ({ context }) => {
    const {sql,staff} = await requireTaxBooks(context.userId,"view");
    const all = await accounts(sql);
    const settlementSeed = AE_SEED.added.find(a => a.name === "Federal Tax Authority - Payable");
    const exact = all.filter(a => a.name.trim().toLowerCase() === settlementSeed?.name.toLowerCase() && a.type === "LIABILITY" && a.is_active);
    const authorities = all.filter(a => a.type === "LIABILITY" && a.is_active && ![AC.VAT_OUTPUT,AC.AP].includes(a.code));
    const funds = all.filter(a => a.type === "ASSET" && a.is_active && ["bank","cash"].includes(a.account_kind || knownAccountKind(a.code,a.type)));
    const balances = await Promise.all(authorities.map(async a => ({code:a.code,amount:await balance(sql,a.code,today())})));
    const settlements = await Promise.all((await settlementRows(sql)).map(async r => ({ id:asStr(r.id),from:dateText(r.from_date),to:dateText(r.to_date),date:dateText(r.posting_date),reference:asStr(r.reference),output:asNum(r.output_amount),input:asNum(r.input_amount),net:asNum(r.net_amount),paid:asNum(r.paid),filedNet:r.filed_net==null?asNum(r.net_amount):asNum(r.filed_net),adjustments:(await returnTotals(sql,asStr(r.id))).adjustments,authorityCode:asStr(r.authority_code),journalId:asStr(r.journal_id) })));
    const payments = (await sql.query<Record<string,unknown>>("select * from tax_return_payments where voided_at is null order by payment_date desc,created_at desc")).map(r => ({id:asStr(r.id),settlementId:asStr(r.settlement_id),date:dateText(r.payment_date),amount:asNum(r.amount),accountCode:asStr(r.account_code),reference:asStr(r.reference),journalId:asStr(r.journal_id)}));
    const adjustmentAccounts=all.filter(a=>a.is_active&&["EXPENSE","REVENUE"].includes(a.type));
    const adjustments=await sql.query<Record<string,unknown>>("select * from tax_return_adjustments where voided_at is null order by posting_date desc");
    return {today:today(),decimals:moneyDecimals(),canManage:taxAdmin(staff.role),adjustmentAccounts,adjustments:adjustments.map(a=>({id:asStr(a.id),settlementId:asStr(a.settlement_id),kind:asStr(a.kind),amount:asNum(a.amount),accountCode:asStr(a.account_code),date:dateText(a.posting_date),reference:asStr(a.reference),reason:asStr(a.reason),journalId:asStr(a.journal_id)})),authorities,funds,defaultAuthority:exact.length===1?exact[0].code:"",balances,settlements,payments,canPost:hasPerm(staff.permissions,"reports","edit",staff.role)};
  });

export const previewTaxReturnSubmission = createServerFn({ method:"GET",name:"tax-settlement.previewTaxReturnSubmission" })
  .middleware([authMiddleware]).validator((d:Period)=>d).handler(async ({data,context}) => {
    const {sql} = await requireTaxBooks(context.userId,"view");
    return preview(sql,data);
  });

export const postTaxReturnSubmission = createServerFn({ method:"POST",name:"tax-settlement.postTaxReturnSubmission" })
  .middleware([authMiddleware]).validator((d:Submission)=>d).handler(async ({data,context}) => {
    const {sql,staff} = await requireTaxBooks(context.userId,"edit");
    const id=requestId(data.requestId), ref=reference(data.reference);
    if (data.confirmed!==true) throw new Error("Confirm posting this VAT submission journal.");
    return withTx(sql,async()=>{
      await sql.query("select id from settings where id='company' for update");
      const old = (await sql.query<Record<string,unknown>>("select * from tax_return_settlements where id=$1 or request_key=$1",[id]))[0];
      if (old) {
        if(old.voided_at||(old.request_key&&old.request_key!==id))throw new Error("This submission request was deleted or superseded. Reopen the form.");
        if (dateText(old.from_date)!==data.from || dateText(old.to_date)!==data.to || dateText(old.posting_date)!==data.date || asStr(old.authority_code)!==data.authorityCode || asStr(old.reference)!==ref) throw new Error("This request was already used for a different submission.");
        return {id:asStr(old.id),journalId:asStr(old.journal_id),alreadyPosted:true};
      }
      const p=await preview(sql,data);
      const prior=(await sql.query<{id:string}>("select id from tax_return_settlements where regime=$1 and from_date=$2 and to_date=$3 and voided_at is not null",[activeRegime(),data.from,data.to]))[0];
      const recordId=prior?.id||id;
      const filedNet=data.filedNet==null?p.report.a7:Number(data.filedNet);
      if(!Number.isFinite(filedNet)||Math.abs(filedNet-historicalMoney(filedNet,2))>1e-8)throw new Error("Enter the verified EmaraTax filed net in AED to two decimals.");
      if (p.blockers.length) throw new Error(p.blockers.join(" "));
      if (p.snapshot!==data.snapshot) throw new Error("The books or form changed. Refresh the preview and confirm the amounts again.");
      if (p.history.length&&(data.historyReviewed!==true||data.historyToken!==p.historyToken||(data.historyReason||"").trim().length<15)) throw new Error("An unlinked FTA closing journal may already settle this return. Link it instead, or confirm and explain (15+ characters) why it belongs to another return.");
      const journal=p.lines.length ? await postJournalEntry(sql,{date:data.date,voucherType:"JOURNAL",refNo:ref,narration:`Tax return settlement ${data.from} to ${data.to} · ${ref}`,sourceType:"TaxReturnSettlement",sourceId:recordId,createdBy:context.userId,lines:p.lines}) : null;
      await sql.query(`insert into tax_return_settlements (id,regime,from_date,to_date,posting_date,reference,output_amount,input_amount,net_amount,output_code,input_code,authority_code,journal_id,snapshot,created_by,filed_net,request_key) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) on conflict(id) do update set posting_date=excluded.posting_date,reference=excluded.reference,output_amount=excluded.output_amount,input_amount=excluded.input_amount,net_amount=excluded.net_amount,journal_id=excluded.journal_id,snapshot=excluded.snapshot,filed_net=excluded.filed_net,request_key=excluded.request_key,voided_at=null,revision=tax_return_settlements.revision+1 where tax_return_settlements.voided_at is not null`,[recordId,activeRegime(),data.from,data.to,data.date,ref,p.report.a5,p.report.a6,p.report.a7,AC.VAT_OUTPUT,AC.VAT_INPUT,p.authority.code,journal?.id||null,p.snapshot,context.userId,filedNet,id]);
      await sql.query(`insert into dashboard_vat_submissions (period_key,from_date,to_date,submitted_at,submitted_by,reference,net_amount) values ($1,$2,$3,now(),$4,$5,$6) on conflict (period_key) do update set submitted_at=excluded.submitted_at,submitted_by=excluded.submitted_by,reference=excluded.reference,net_amount=excluded.net_amount,revoked_at=null`,[`${data.from}_${data.to}`,data.from,data.to,context.userId,ref,p.report.a7]);
      await writeAudit(sql,staff,{action:"TAX_RETURN_SUBMISSION",entityType:"TaxReturnSettlement",entityId:recordId,entityNo:ref,amount:p.report.a7,newData:{period:[data.from,data.to],journalId:journal?.id||null,output:p.report.a5,input:p.report.a6}});
      return {id:recordId,journalId:journal?.id||"",alreadyPosted:false};
    });
  });

export const postTaxReturnPayment = createServerFn({method:"POST",name:"tax-settlement.postTaxReturnPayment"})
  .middleware([authMiddleware]).validator((d:Payment)=>d).handler(async ({data,context})=>{
    const {sql,staff}=await requireTaxBooks(context.userId,"edit");
    const id=requestId(data.requestId),ref=reference(data.reference);
    date(data.date);
    const amount=money(data.amount);
    if (!Number.isFinite(data.amount) || amount<=0 || Math.abs(data.amount-amount)>0.000001) throw new Error("Enter a positive payment in the company's currency precision.");
    if (data.confirmed!==true) throw new Error("Confirm that this payment was actually made through EmaraTax / your bank.");
    if (data.date>today()) throw new Error("A payment date cannot be in the future.");
    return withTx(sql,async()=>{
      await sql.query("select id from settings where id='company' for update");
      const old=(await sql.query<Record<string,unknown>>("select * from tax_return_payments where id=$1 or request_key=$1",[id]))[0];
      if(old){
        if(old.voided_at||(old.request_key&&old.request_key!==id))throw new Error("This payment request was deleted or superseded. Reopen the form.");
        if(asStr(old.settlement_id)!==data.settlementId || dateText(old.payment_date)!==data.date || asNum(old.amount)!==amount || asStr(old.account_code)!==data.accountCode || asStr(old.reference)!==ref)throw new Error("This request was already used for a different payment.");
        return {id:asStr(old.id),journalId:asStr(old.journal_id),alreadyPosted:true};
      }
      if (!data.settlementId) {
        const code=String(data.authorityCode||""),all=await accounts(sql);authorityAccount(all,code);
        const fund=all.find(a=>a.code===data.accountCode&&a.is_active&&a.type==="ASSET"&&["cash","bank"].includes(a.account_kind||knownAccountKind(a.code,a.type)));
        if(!fund)throw new Error("Select an active cash or bank account.");
        let historicalEntry = "";
        if(data.historicalJournalId){
          const h=(await ftaHistory(sql,code)).find(h=>h.id===data.historicalJournalId);
          if(!h||h.linked||!["","Manual"].includes(h.source)||h.lines.some(l=>![AC.VAT_OUTPUT,AC.VAT_INPUT,code].includes(l.code))||Math.abs(h.output-h.input-h.authority)>1e-7)throw new Error("This historical closing journal changed. Refresh and select it again.");
          historicalEntry=` · historical closing entry ${h.entryNo}`;
        }
        const sourceId=data.historicalJournalId?`VatDirectPayment:${id}:${data.historicalJournalId}`:`VatDirectPayment:${id}`;
        const prior=(await sql.query<Record<string,unknown>>("select * from vouchers where source_type='Manual' and (source_id=$1 or source_id like $2) order by entry_no limit 1",[`VatDirectPayment:${id}`,`VatDirectPayment:${id}:%`]))[0];
        if(prior){
          if(prior.reversed_by||prior.reversal_of||prior.status==='REVERSED')throw new Error("This payment request was deleted or corrected. Reopen the form.");
          const lines=await sql.query<Record<string,unknown>>("select account_code,debit,credit from voucher_lines where voucher_id=$1",[prior.id]);
          if(dateText(prior.voucher_date)!==data.date||asStr(prior.ref_no)!==ref||lines.length!==2||!lines.some(l=>l.account_code===code&&asNum(l.debit)===amount&&!asNum(l.credit))||!lines.some(l=>l.account_code===fund.code&&asNum(l.credit)===amount&&!asNum(l.debit)))throw new Error("This request was already used for a different payment.");
          return {id:asStr(prior.id),journalId:asStr(prior.id),alreadyPosted:true};
        }
        const duplicate=await sql.query(`select v.id from vouchers v join voucher_lines l on l.voucher_id=v.id where v.ref_no=$1 and l.account_code=$2 and l.debit>0 and ${LIVE_VOUCHER_SQL} limit 1`,[ref,code]);
        if(duplicate.length)throw new Error("This payment reference has already been recorded. Check the FTA account.");
        let cap=Math.max(0,await balance(sql,code,today()));
        if(data.historicalJournalId){
          // The link is kept on the payment voucher (source_id suffix) so the same closing cannot be paid twice.
          const h=(await ftaHistory(sql,code)).find(h=>h.id===data.historicalJournalId)!;
          const paidRows=await sql.query<{n:number}>(`select coalesce(sum(l.debit-l.credit),0) as n from vouchers v join voucher_lines l on l.voucher_id=v.id where v.source_type='Manual' and v.source_id like $1 and l.account_code=$2 and ${LIVE_VOUCHER_SQL}`,[`VatDirectPayment:%:${h.id}`,code]);
          cap=Math.max(0,Math.min(cap,money(h.authority-asNum(paidRows[0]?.n))));
          if(amount>cap)throw new Error(`Payment exceeds the unpaid amount of historical closing entry ${h.entryNo} (${cap.toFixed(moneyDecimals())}).`);
        }else if(amount>cap&&data.advance!==true)throw new Error(`Payment exceeds the FTA ledger balance (${cap.toFixed(moneyDecimals())}). Confirm it as an advance payment to continue.`);
        const journal=await postJournalEntry(sql,{date:data.date,voucherType:"PAYMENT",refNo:ref,narration:`VAT payment${historicalEntry} · ${ref}`,sourceType:"Manual",sourceId,createdBy:context.userId,lines:[{code,debit:amount},{code:fund.code,credit:amount}]});
        await writeAudit(sql,staff,{action:"TAX_RETURN_PAYMENT",entityType:"Voucher",entityId:journal.id,entityNo:ref,amount,newData:{authorityCode:code,accountCode:fund.code,date:data.date,direct:true,historicalJournalId:data.historicalJournalId||null,advance:data.advance===true}});
        return {id:journal.id,journalId:journal.id,alreadyPosted:false};
      }
      const s=(await settlementRows(sql)).find(r=>asStr(r.id)===data.settlementId);
      if(!s)throw new Error("Select a saved submission first.");
      
      const code=asStr(s.authority_code);
      const all=await accounts(sql);authorityAccount(all,code);
      const fund=all.find(a=>a.code===data.accountCode && a.is_active && a.type==="ASSET" && ["cash","bank"].includes(a.account_kind || knownAccountKind(a.code,a.type)));
      if(!fund)throw new Error("Select an active cash or bank account.");
      const due=money(Math.max(0,Math.min(money(asNum(s.net_amount)+(await returnTotals(sql,asStr(s.id))).adjustments-asNum(s.paid)),await balance(sql,code,today()))));
      if(amount>due)throw new Error(`Payment exceeds the remaining payable amount (${due.toFixed(2)}). Refresh the form; credits or another payment may have changed it.`);
      if((await sql.query("select id from tax_return_payments where authority_code=$1 and reference=$2 and voided_at is null",[code,ref])).length)throw new Error("This payment reference has already been recorded. Check the payment history.");
      if((await sql.query(`select v.id from vouchers v join voucher_lines l on l.voucher_id=v.id where v.ref_no=$1 and l.account_code=$2 and l.debit>0 and ${LIVE_VOUCHER_SQL} limit 1`,[ref,code])).length)throw new Error("This payment reference has already been recorded. Check the FTA account.");
      const prior=(await sql.query<{id:string}>("select id from tax_return_payments where authority_code=$1 and reference=$2 and voided_at is not null",[code,ref]))[0];
      const recordId=prior?.id||id;
      const journal=await postJournalEntry(sql,{date:data.date,voucherType:"PAYMENT",refNo:ref,narration:`Tax authority payment · ${dateText(s.from_date)} to ${dateText(s.to_date)} · ${ref}`,sourceType:"TaxReturnPayment",sourceId:recordId,createdBy:context.userId,lines:[{code,debit:amount},{code:fund.code,credit:amount}]});
      await sql.query(`insert into tax_return_payments (id,settlement_id,payment_date,amount,account_code,authority_code,reference,journal_id,created_by,request_key) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict(id) do update set settlement_id=excluded.settlement_id,payment_date=excluded.payment_date,amount=excluded.amount,account_code=excluded.account_code,journal_id=excluded.journal_id,created_by=excluded.created_by,request_key=excluded.request_key,voided_at=null,revision=tax_return_payments.revision+1 where tax_return_payments.voided_at is not null`,[recordId,data.settlementId,data.date,amount,fund.code,code,ref,journal.id,context.userId,id]);
      await writeAudit(sql,staff,{action:"TAX_RETURN_PAYMENT",entityType:"TaxReturnPayment",entityId:recordId,entityNo:ref,amount,newData:{settlementId:data.settlementId,journalId:journal.id,account:fund.code,date:data.date}});
      return {id:recordId,journalId:journal.id,alreadyPosted:false};
    });
  });

function isTaxLegacySource(s:string){ return ["TaxReturnSettlement","TaxReturnPayment","TaxReturnAdjustment"].includes(s); }

export const scanTaxReturnHistory = createServerFn({method:"GET",name:"tax-settlement.scanTaxReturnHistory"})
 .middleware([authMiddleware]).validator((d:{authorityCode:string})=>d).handler(async({data,context})=>{
  const {sql}=await requireTaxBooks(context.userId,"view");authorityAccount(await accounts(sql),data.authorityCode);
  const rows=await ftaHistory(sql,data.authorityCode);const unlinked=rows.filter(h=>!h.linked&&!isTaxLegacySource(h.source));
  return {rows:rows.map(h=>({...h,isClosing:h.lines.length>1&&h.lines.every(l=>[AC.VAT_OUTPUT,AC.VAT_INPUT,data.authorityCode].includes(l.code))&&Math.abs(h.output-h.input-h.authority)<1e-7})),token:JSON.stringify(unlinked.map(h=>[h.id,h.date,h.output,h.input,h.authority])),balance:await ftaBalance(sql,data.authorityCode)};
 });

export const linkTaxReturnHistory = createServerFn({method:"POST",name:"tax-settlement.linkTaxReturnHistory"})
 .middleware([authMiddleware]).validator((d:{voucherId:string;authorityCode:string;kind:"submission"|"payment"|"adjustment";from?:string;to?:string;settlementId?:string;filedNet?:number;reference:string;confirmed:boolean;adjustmentKind?:string;reason?:string})=>d)
 .handler(async({data,context})=>{
  const {sql,staff}=await requireTaxBooks(context.userId,"edit");assertTaxAdmin(staff.role);const ref=reference(data.reference);
  if(data.confirmed!==true)throw new Error("Confirm that the selected historical journal belongs to this return. Linking never posts another journal.");
  return withTx(sql,async()=>{
   await sql.query("select id from settings where id='company' for update");
   authorityAccount(await accounts(sql),data.authorityCode);
   const h=(await ftaHistory(sql,data.authorityCode)).find(h=>h.id===data.voucherId);
   if(!h||h.linked||!["","Manual"].includes(h.source))throw new Error("Choose an unlinked live manual FTA journal. This journal is already linked or is not eligible.");
   const totalDr=h.lines.reduce((n,l)=>n+l.debit,0),totalCr=h.lines.reduce((n,l)=>n+l.credit,0);
   if(Math.abs(totalDr-totalCr)>0.0000001)throw new Error("The historical journal is not balanced at its saved precision. Reconcile it first.");
   const id=data.voucherId;
   if(data.kind==='submission'){
    const from=date(String(data.from||'')),to=date(String(data.to||''));if(from>to)throw new Error("Invalid historical return range.");
    if(h.lines.some(l=>![AC.VAT_OUTPUT,AC.VAT_INPUT,data.authorityCode].includes(l.code))||Math.abs(h.output-h.input-h.authority)>1e-7)throw new Error("Choose the VAT closing journal with output, input and FTA control lines only.");
    if((await sql.query("select id from tax_return_settlements where voided_at is null and regime=$1 and from_date <= $2 and to_date >= $3",[activeRegime(),to,from])).length)throw new Error("This return range is already linked or overlaps a submitted return.");
    const filed=Number(data.filedNet);if(!Number.isFinite(filed)||Math.abs(historicalMoney(filed,2)-filed)>1e-8)throw new Error("Enter the verified EmaraTax filed net in AED to two decimals.");
    const current=await vat201Report({data:{from,to}});
    const prior=(await sql.query<{id:string}>("select id from tax_return_settlements where regime=$1 and from_date=$2 and to_date=$3 and voided_at is not null",[activeRegime(),from,to]))[0];
    const recordId=prior?.id||id;
    await sql.query(`insert into tax_return_settlements(id,regime,from_date,to_date,posting_date,reference,output_amount,input_amount,net_amount,output_code,input_code,authority_code,journal_id,snapshot,created_by,filed_net,record_origin,request_key) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'LINKED',$13) on conflict(id) do update set posting_date=excluded.posting_date,reference=excluded.reference,output_amount=excluded.output_amount,input_amount=excluded.input_amount,net_amount=excluded.net_amount,journal_id=excluded.journal_id,snapshot=excluded.snapshot,filed_net=excluded.filed_net,record_origin='LINKED',request_key=excluded.request_key,voided_at=null,revision=tax_return_settlements.revision+1 where tax_return_settlements.voided_at is not null`,[recordId,activeRegime(),from,to,h.date,ref,h.output,h.input,h.authority,AC.VAT_OUTPUT,AC.VAT_INPUT,data.authorityCode,h.id,JSON.stringify({origin:'LINKED',currentReportNet:current.a7,filedNet:filed,originalJournal:h}),context.userId,filed]);
    await sql.query(`insert into dashboard_vat_submissions(period_key,from_date,to_date,submitted_at,submitted_by,reference,net_amount) values ($1,$2,$3,now(),$4,$5,$6) on conflict(period_key) do update set submitted_at=excluded.submitted_at,submitted_by=excluded.submitted_by,reference=excluded.reference,net_amount=excluded.net_amount,revoked_at=null`,[`${from}_${to}`,from,to,context.userId,ref,filed]);
   }else{
    const parent=(await sql.query<Record<string,unknown>>("select * from tax_return_settlements where id=$1 and voided_at is null",[data.settlementId]))[0];
    if(!parent||asStr(parent.authority_code)!==data.authorityCode)throw new Error("Select the linked return using this same FTA account.");
    const other=h.lines.filter(l=>l.code!==data.authorityCode);
    if(h.lines.length!==2||other.length!==1)throw new Error("A historical payment/adjustment needs one FTA line and one offset account. Reconcile combined journals separately.");
    if(data.kind==='payment'){
     if(h.authority>=0||other[0].credit<=0||!["bank","cash"].includes(other[0].accountKind||knownAccountKind(other[0].code,other[0].type)))throw new Error("Select a debit-to-FTA / credit-to-cash-or-bank payment journal.");
     await sql.query("insert into tax_return_payments(id,settlement_id,payment_date,amount,account_code,authority_code,reference,journal_id,created_by,record_origin,request_key) values ($1,$2,$3,$4,$5,$6,$7,$1,$8,'LINKED',$1)",[id,parent.id,h.date,-h.authority,other[0].code,data.authorityCode,ref,context.userId]);
    }else{
     const kind=String(data.adjustmentKind||'');if(!['FINE','ROUNDING'].includes(kind)||!["EXPENSE","REVENUE"].includes(other[0].type)||(kind==='FINE'&&(h.authority<=0||other[0].type!=='EXPENSE'))||(data.reason||'').trim().length<15)throw new Error("Select fine/rounding, a valid offset account and a reconciliation reason (15+ characters).");
     await sql.query("insert into tax_return_adjustments(id,settlement_id,kind,amount,account_code,authority_code,posting_date,reference,reason,journal_id,created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$1,$10)",[id,parent.id,kind,h.authority,other[0].code,data.authorityCode,h.date,ref,data.reason,context.userId]);
    }
   }
   await writeAudit(sql,staff,{action:'LINK_HISTORICAL_FTA_JOURNAL',entityType:'Voucher',entityId:id,newData:data,notes:'Existing saved journal linked without creating or changing any financial entry.'});return {id,journalId:id,linked:true};
  });
 });

export const postTaxReturnAdjustment = createServerFn({ method: "POST", name: "tax-settlement.postTaxReturnAdjustment" })
 .middleware([authMiddleware]).validator((d:{requestId:string;settlementId:string;kind:string;date:string;amount:number;accountCode:string;reference:string;reason:string;verified:boolean})=>d)
 .handler(async({data,context})=>{
  const {sql,staff}=await requireTaxBooks(context.userId,'edit');assertTaxAdmin(staff.role);historicalDate(data.date);const id=requestId(data.requestId),ref=reference(data.reference),amount=money(data.amount);
  if(data.verified!==true||!['FINE','ROUNDING'].includes(data.kind)||(data.reason||'').trim().length<15||!Number.isFinite(data.amount)||Math.abs(amount-data.amount)>1e-8||!amount)throw new Error("Choose fine or rounding, a nonzero amount, evidence/reference and a verified reason (15+ characters).");
  return withTx(sql,async()=>{
   await sql.query("select id from settings where id='company' for update");
   const old=(await sql.query<Record<string,unknown>>("select * from tax_return_adjustments where id=$1",[id]))[0];
   if(old){if(old.voided_at||old.settlement_id!==data.settlementId||old.kind!==data.kind||asNum(old.amount)!==amount||old.account_code!==data.accountCode||taxDate(old.posting_date)!==data.date||old.reference!==ref)throw new Error("This adjustment request was changed or deleted. Reopen the form.");return {id,journalId:asStr(old.journal_id)};}
   const s=(await sql.query<Record<string,unknown>>("select * from tax_return_settlements where id=$1 and voided_at is null",[data.settlementId]))[0];if(!s)throw new Error("Select an active return.");
   const account=(await accounts(sql)).find(a=>a.code===data.accountCode&&a.is_active&&['EXPENSE','REVENUE'].includes(a.type));
   if(!account||(data.kind==='FINE'&&(amount<=0||account.type!=='EXPENSE')))throw new Error("Use a dedicated expense account for fines, or an expense/revenue account for rounding.");
   if(data.kind==='ROUNDING'){
    const booked=(await sql.query<{n:number}>("select coalesce(sum(amount),0) as n from tax_return_adjustments where settlement_id=$1 and kind='ROUNDING' and voided_at is null",[s.id]))[0];
    const gap=money(asNum(s.filed_net??s.net_amount)-asNum(s.net_amount)-asNum(booked?.n));
    if(gap!==amount)throw new Error(`The documented rounding difference is ${gap.toFixed(2)}. Do not write off tax actually due or adjust a report-only difference.`);
   }
   if((await sql.query("select id from tax_return_adjustments where settlement_id=$1 and kind=$2 and reference=$3 and voided_at is null",[s.id,data.kind,ref])).length)throw new Error("This assessment/rounding reference is already recorded.");
   const code=asStr(s.authority_code);authorityAccount(await accounts(sql),code);
   const journal=await postJournalEntry(sql,{date:data.date,refNo:ref,narration:`${data.kind} · ${data.reason}`,sourceType:'TaxReturnAdjustment',sourceId:id,createdBy:context.userId,lines:[signLine(account.code,amount),signLine(code,-amount)]});
   await sql.query("insert into tax_return_adjustments(id,settlement_id,kind,amount,account_code,authority_code,posting_date,reference,reason,journal_id,created_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",[id,s.id,data.kind,amount,account.code,code,data.date,ref,data.reason,journal.id,context.userId]);
   await writeAudit(sql,staff,{action:'FTA_ADJUSTMENT',entityType:'TaxReturnAdjustment',entityId:id,amount,newData:data,notes:'Separate non-VAT fine/rounding journal; original return and invoice tax unchanged.'});return {id,journalId:journal.id};
  });
 });
