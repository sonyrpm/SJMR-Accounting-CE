import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import { PGlite } from '@electric-sql/pglite';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const appDb = { asStr: x => String(x ?? ''), asNum: x => Number(x || 0), asDate: x => x instanceof Date ? x.toISOString().slice(0,10) : String(x || '').slice(0,10) };
const utils = { formatDate: x => String(x || '').slice(0,10).split('-').reverse().join('/') };
function load(file, mocks = {}, globals = {}, source) {
  const code = ts.transpileModule(source ?? fs.readFileSync(path.join(root,file),'utf8'), { fileName:file.replace(/\.mjs$/,'.ts'), compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX} }).outputText;
  const mod={exports:{}};
  vm.runInNewContext(code,{module:mod,exports:mod.exports,console,Error,Promise,Blob,Uint8Array,atob,...globals,require(name){
    if(name in mocks)return mocks[name];
    if(name==='@/lib/app-db')return appDb;
    if(name==='@/lib/utils')return utils;
    if(name.startsWith('@/') || name.startsWith('.')) {
      let next=name.startsWith('@/')?'src/'+name.slice(2):path.join(path.dirname(file),name);
      if(!path.extname(next))next+=fs.existsSync(path.join(root,next+'.ts'))?'.ts':'.tsx';
      return load(next,mocks,globals);
    }
    return require(name);
  }});
  return mod.exports;
}
const money = load('src/lib/money.ts');
const common = { '@/lib/money': money };
const { readVoucherBalances, saveVoucherBalances, voucherPrintAllocations, voucherPartyBalances }=load('src/lib/server/voucher-print.ts',common);
const { toSheet }=load('src/lib/print-doc.ts');
const { VoucherPrintSheet, planVoucherPages }=load('src/components/voucher-print.tsx',common);
const settings={company_name:'Example & Company',address:'Example street',phone:'0500000000',email:'accounts@example.test',currency:'AED',invoice_lang:'en',invoice_print_opts:'{}',invoice_accent:'#174264'};
const voucher=(kind,extra={})=>toSheet(kind,{receiptNo:'RV-00461',paymentNo:'PV-00461',receiptDate:'2026-10-23',paymentDate:'2026-10-23',customerName:'Customer <name>',supplierName:'Supplier <name>',amount:2257.5,paymentMethod:'BANK',cashAccount:'Main bank',...extra});
function markup(kind, doc, s=settings){return renderToStaticMarkup(jsx.jsx(VoucherPrintSheet,{kind,settings:s,doc}));}
test('receipt and payment print allocations read saved rows and legacy links without writing',async()=>{
  const db=new PGlite();
  try {
    await db.exec(`create table invoices(id text,customer_id text,invoice_no text,invoice_date date,total_amount numeric,balance numeric,status text);
    create table purchases(id text,supplier_id text,supplier_inv_no text,purchase_date date,total_amount numeric,balance numeric,status text);
    create table receipt_allocations(id text,receipt_id text,invoice_id text,amount numeric);
    create table vendor_payment_allocations(id text,payment_id text,purchase_id text,amount numeric);
    insert into invoices values('i1','c1','INV-101','2026-10-01',1050,50,'ISSUED'),('i2','c1','INV-102','2026-10-02',2100,900,'ISSUED'),('other','c2','PRIVATE-INVOICE','2026-10-03',100,100,'ISSUED');
    insert into purchases values('p1','s1','VENDOR-555','2026-10-01',1050,0,'ISSUED');
    insert into receipt_allocations values('a1','r1','i1',1000),('a2','r1','i2',1200);
    insert into vendor_payment_allocations values('a3','v1','p1',1000);`);
    const statements=[];const sql={async query(q,p){statements.push(q);return (await db.query(q,p)).rows;}};
    const rows=await voucherPrintAllocations(sql,'receipt',{id:'r1',customer_id:'c1',amount:2257.5});
    assert.deepEqual(JSON.parse(JSON.stringify(rows)).map(r=>[r.documentNo,r.date,r.total,r.allocated]),[['INV-101','2026-10-01',1050,1000],['INV-102','2026-10-02',2100,1200]]);
    const pay=await voucherPrintAllocations(sql,'payment',{id:'v1',supplier_id:'s1',amount:1000});
    assert.equal(pay[0].documentNo,'VENDOR-555');assert.equal(pay[0].allocated,1000);
    assert.equal(pay[0].currentBalance, 0);
    assert.equal(pay[0].remainingBalance, undefined);
    const { stringifyDocLayouts } = load('src/lib/doc-layouts.ts');
    const layouts = stringifyDocLayouts({ on: false, map: {}, vouchers: {
      payment: { enabled: true, columns: ['document', 'amount', 'balance'] },
    } });
    const payment = voucher('payment', { amount: 1000, allocations: pay });
    const config = { ...settings, invoice_doc_layouts: layouts };
    assert.match(markup('payment', payment, config), /0[.]00<\/span><\/span><span class="voucher-current-balance">Current<\/span>/);
    await db.exec("update purchases set status='CANCELLED' where id='p1'");
    const cancelled = await voucherPrintAllocations(sql, 'payment', { id: 'v1', supplier_id: 's1' });
    assert.equal(cancelled[0].currentBalance, undefined);
    assert.match(markup('payment', voucher('payment', { amount: 1000, allocations: cancelled }), config), /class="voucher-na">n\/a/);
    const legacy=await voucherPrintAllocations(sql,'receipt',{id:'legacy',invoice_id:'i1',customer_id:'c1',amount:90,discount_amount:10});assert.equal(legacy[0].allocated,100);
    const legacyPay=await voucherPrintAllocations(sql,'payment',{id:'legacy-pay',purchase_id:'p1',supplier_id:'s1',amount:100});assert.equal(legacyPay[0].documentNo,'VENDOR-555');
    const none=await voucherPrintAllocations(sql,'receipt',{id:'none',customer_id:'c1',amount:100});assert.equal(none.length,0);
    const privateRow=await voucherPrintAllocations(sql,'receipt',{id:'legacy',invoice_id:'other',customer_id:'c1',amount:90});assert.ok(!JSON.stringify(privateRow).includes('PRIVATE-INVOICE'));assert.equal(privateRow[0].currentBalance,undefined);
    assert.ok(statements.every(q=>/^select/i.test(q.trim())),'printing only reads');
  }finally{await db.close();}
});
test('both vouchers display every invoice field, partial against-account balance and separate discount',()=>{
  for(const kind of ['receipt','payment']){
    const doc=voucher(kind,{discountAmount:10,allocations:[{documentId:'i1',documentNo:'SUPPLIER-OR-INV-123',date:'2026-10-01',total:2500,allocated:2200}]});
    const before=JSON.stringify(doc);const html=markup(kind,doc);
    for(const text of ['SUPPLIER-OR-INV-123','01/10/2026','2,500.00','2,200.00','67.50','2,257.50','Settlement discount','10.00','Amount in words'])assert.ok(html.includes(text),text);
    assert.ok(html.includes(kind==='receipt'?'Received from':'Paid to'));assert.ok(html.includes(kind==='receipt'?'Amount received':'Amount paid'));
    for(const bad of ['Bill To','Invoice Details','Invoice Amount in Words','Payment Terms','Taxable','VAT 5%'])assert.ok(!html.includes(bad),bad);
    assert.ok(html.includes('&lt;name&gt;'));assert.equal(JSON.stringify(doc),before);
  }
});
test('receipt and payment allocation headings use the new English and Arabic labels', () => {
  const { stringifyDocLayouts } = load('src/lib/doc-layouts.ts');
  for (const kind of ['receipt', 'payment']) {
    const doc = voucher(kind, { allocations: [
      { documentId: 'i1', documentNo: 'INV-1', date: '2026-10-01', total: 2500, allocated: 2200, remainingBalance: 300 },
    ] });
    const layouts = stringifyDocLayouts({ on: false, map: {}, vouchers: {
      [kind]: { enabled: true, columns: ['amount', 'balance'] },
    } });
    const html = markup(kind, doc, { ...settings, invoice_lang: 'both', invoice_doc_layouts: layouts });
    // Fix 774: with both languages the English name is on the first line and the Arabic name under it
    assert.match(html, kind === 'receipt' ? /Receipt Amount<\/span><span class="voucher-th-ar" dir="rtl">مبلغ الإيصال/ : /Payment Amount<\/span><span class="voucher-th-ar" dir="rtl">مبلغ الدفع/);
    assert.doesNotMatch(html, /Received Amount/);
    assert.match(html, /Invoice Balance<\/span><span class="voucher-th-ar" dir="rtl">رصيد الفاتورة/);
    assert.doesNotMatch(html, /Allocated amount|balance after allocation/);
    assert.match(html, /2,200[.]00/);
    assert.match(html, /300[.]00/);
  }
});
test('Minimal Classic is opt-in per voucher and leaves out allocation details in print and page planning', () => {
  const { parseDocLayouts, stringifyDocLayouts } = load('src/lib/doc-layouts.ts');
  for (const kind of ['receipt', 'payment']) {
    const other = kind === 'receipt' ? 'payment' : 'receipt';
    const allocations = Array.from({ length: 230 }, (_, i) => ({
      documentId: String(i), documentNo: 'PRIVATE-INVOICE-' + i,
      date: '2026-10-01', total: 10, allocated: 9,
    }));
    const doc = voucher(kind, { allocations, notes: 'Bank transfer confirmed', discountAmount: 10 });
    const raw = stringifyDocLayouts({ on: false, map: {}, minimalVouchers: { [kind]: true, [other]: false } });
    assert.equal(parseDocLayouts(raw).minimalVouchers[kind], true);
    assert.equal(parseDocLayouts(raw).minimalVouchers[other], undefined);
    const configured = { ...settings, invoice_doc_layouts: raw };
    assert.equal(planVoucherPages(configured, doc, kind).length, 1);
    const html = markup(kind, doc, configured);
    assert.doesNotMatch(html, /PRIVATE-INVOICE|Against account|Received Amount|<table>/);
    assert.match(html, /Bank transfer confirmed/);
    assert.match(html, /2,257[.]50/);
    assert.match(html, /Settlement discount/);
    assert.match(markup(other, doc, configured), /PRIVATE-INVOICE-229/);
  }
});
test("custom voucher fields are independent, opt in, and use the saved balances", async () => {
  const { stringifyDocLayouts } = load("src/lib/doc-layouts.ts");
  const { voucherDefaultDescription } = load("src/lib/voucher-design.ts");
  const db = new PGlite();
  try {
    await db.exec(`create table receipts(id text, print_balances jsonb);
      create table invoices(id text, customer_id text, invoice_no text, invoice_date date, total_amount numeric, balance numeric, status text);
      create table receipt_allocations(id text, receipt_id text, invoice_id text, amount numeric);
      insert into receipts values ('r1', null);
      insert into invoices values ('i1','c1','INVOICE-001','2026-10-01',19000,6000,'ISSUED');
      insert into receipt_allocations values ('a1','r1','i1',13000);`);
    const sql = { async query(query, params) { return (await db.query(query, params)).rows; } };
    const legacy = await voucherPrintAllocations(sql, "receipt", { id: "r1", customer_id: "c1" });
    assert.equal(legacy[0].remainingBalance, undefined);
    assert.equal(legacy[0].currentBalance, 6000);
    const balanceLayout = stringifyDocLayouts({ on: false, map: {}, vouchers: {
      receipt: { enabled: true, columns: ["document", "balance"] },
    } });
    const balanceSettings = { ...settings, invoice_lang: "both", invoice_doc_layouts: balanceLayout };
    const legacyDoc = voucher("receipt", { amount: 13000, allocations: legacy });
    assert.match(markup("receipt", legacyDoc, balanceSettings), /6,000[.]00<\/span><\/span><span class="voucher-current-balance">Current \/ الحالي<\/span>/);
    assert.equal(planVoucherPages(balanceSettings, legacyDoc)[0].items[0].lineWeight, 2);
    assert.equal((await sql.query("select print_balances from receipts"))[0].print_balances, null);
    await saveVoucherBalances(sql, "receipt", "r1", "c1", 8500, "i1", 13000);
    await db.exec("update invoices set balance=123");
    const [row] = await sql.query("select id, print_balances from receipts");
    const allocations = await voucherPrintAllocations(sql, "receipt", { ...row, customer_id: "c1" });
    const doc = voucher("receipt", { amount: 13000, allocations, partyBalance: readVoucherBalances(row.print_balances).party });
    const custom = {
      enabled: true,
      columns: ["balance", "document"],
      fields: { partyBalance: true, account: false },
      labels: { balance: { en: "Remaining after receipt", ar: "" } },
      hideZero: true,
      useDefaultDescription: true,
      defaultDescription: "Received from {party_name} via {payment_method} ({voucher_no})",
    };
    assert.equal(voucherDefaultDescription(custom, "Harbour Hotel", "RV-001", "BANK_TRANSFER"), "Received from Harbour Hotel via BANK TRANSFER (RV-001)");
    const config = { ...settings, invoice_doc_layouts: stringifyDocLayouts({ on: false, map: {}, vouchers: { receipt: custom } }) };
    const receipt = markup("receipt", doc, config);
    assert.match(receipt, /Remaining after receipt.*Invoice No/);
    assert.match(receipt, /6,000[.]00/);
    assert.doesNotMatch(receipt, /class="voucher-current-balance"/);
    assert.equal(allocations[0].currentBalance, undefined);
    await db.exec("update receipt_allocations set amount=12000 where id='a1'");
    const changed = await voucherPrintAllocations(sql, "receipt", { ...row, customer_id: "c1" });
    assert.equal(changed[0].remainingBalance, undefined);
    assert.equal(changed[0].currentBalance, 123);
    assert.match(receipt, /Customer balance after posting/);
    assert.match(receipt, /8,500[.]00/);
    assert.doesNotMatch(receipt, /123[.]00|Main bank|Against account|Received Amount/);
    assert.doesNotMatch(markup("payment", doc, config), /Remaining after receipt|8,500[.]00/);
    assert.doesNotMatch(markup("receipt", doc), /6,000[.]00|8,500[.]00/);
  } finally {
    await db.close();
  }
});
test("voucher description templates apply the one-unit threshold and support optional Arabic", () => {
  const { parseVoucherDesign, voucherDefaultDescription } = load("src/lib/voucher-design.ts");
  const base = { date: "2026-11-22", amount: 130, currency: "AED", decimals: 2 };
  const receipt = { ...base, kind: "receipt", partyBalance: 0.99, allocations: [
    { documentNo: "INV-1", remainingBalance: 1 },
    { documentNo: "INV-2", remainingBalance: 0.50 },
  ] };
  const enabled = { useDefaultDescription: true };
  const text = voucherDefaultDescription(enabled, "Harbour Hotel", "RV-1", "BANK_TRANSFER", receipt);
  assert.equal(text, "Payment received from Harbour Hotel against invoices INV-1, INV-2.\nRemaining invoice balance: INV-1 (AED 1.00).");
  assert.doesNotMatch(text, /Customer balance|0[.]50|[؀-ۿ]/);
  const payment = { ...base, kind: "payment", partyBalance: -30, allocations: [{ documentNo: "SUP-1", remainingBalance: 0.20 }] };
  const paid = voucherDefaultDescription(parseVoucherDesign({ ...enabled, descriptionArabic: true }), "Delta Supplies", "PV-1", "CASH", payment);
  assert.match(paid, /Payment made to Delta Supplies against supplier invoice SUP-1/);
  assert.match(paid, /Supplier credit balance: AED 30[.]00/);
  assert.match(paid, /تم دفع مبلغ إلى/);
  assert.match(paid, /الرصيد الدائن للمورد/);
  assert.doesNotMatch(paid, /Remaining bill balance|0[.]20/);
  assert.equal(voucherDefaultDescription({}, "Harbour Hotel", "RV-1", "CASH", receipt), "");
  const custom = { ...enabled, defaultDescription: "{voucher_no}: {amount}\nBalance: {customer_balance}" };
  assert.equal(voucherDefaultDescription(custom, "Harbour Hotel", "RV-1", "BANK_TRANSFER", receipt), "RV-1: AED 130.00");
  assert.equal(voucherDefaultDescription(enabled, "Harbour Hotel", "RV-1", "CASH", { ...receipt, allocations: [] }), "Payment received from Harbour Hotel.");
});
test('fully unallocated vouchers show Against account and the full amount; no fabricated invoice',()=>{
  for(const kind of ['receipt','payment']){
    const html=markup(kind,voucher(kind));assert.match(html,/Against account/);assert.match(html,/2,257\.50/);assert.doesNotMatch(html,/INV-101|VENDOR-555/);
  }
});
test('large and long-text allocations paginate without dropping rows and totals appear once',()=>{
  const allocations=Array.from({length:230},(_,i)=>({documentId:String(i),documentNo:`INVOICE-${i}-`+'LONG'.repeat(18),date:'2026-10-01',total:10,allocated:10}));
  const doc=voucher('receipt',{amount:2300,allocations,notes:'Note '.repeat(120)});
  const pages=planVoucherPages(settings,doc);assert.ok(pages.length>1);assert.equal(pages.flatMap(p=>p.items).filter(r=>r.allocated!=null).length,230);
  const html=markup('receipt',doc);assert.match(html,/INVOICE-229-/);assert.equal((html.match(/Amount received/g)||[]).length,1);assert.equal((html.match(/data-print-ready="1"/g)||[]).length,pages.length);
});
test('the same voucher design supports INR and Arabic labels and hides disabled branding',()=>{
  const html=markup('payment',voucher('payment'),{...settings,currency:'INR',invoice_lang:'ar',invoice_print_opts:JSON.stringify({companyName:false,logo:false,signCompany:false,signCustomer:false})});
  assert.match(html,/سند صرف/);assert.doesNotMatch(html,/voucher-caption">INR/);assert.doesNotMatch(html,/Example &amp; Company/);assert.match(html,/روبية/);assert.doesNotMatch(html,/Rupees/);assert.match(html,/dir="rtl"/);
});
test('Fix 778: the currency name under the date shows only when no currency mark is printed',()=>{
  const withMark=markup('receipt',voucher('receipt'),settings);
  assert.doesNotMatch(withMark,/voucher-caption">AED</);
  const noMark=markup('receipt',voucher('receipt'),{...settings,currency_symbol:'none'});
  assert.match(noMark,/voucher-caption">AED</);
});
test('receipt and payment use the invoice stamp and signature size and position',()=>{
  const tuned={...settings,stamp_url:'data:image/png;base64,AA',signature_url:'data:image/png;base64,BB',stamp_size_pt:90,signature_size_pt:30,stamp_offset_pt:12,signature_offset_pt:-8,stamp_offset_y_pt:6,signature_offset_y_pt:4};
  for(const kind of ['receipt','payment']){
    const html=markup(kind,voucher(kind),tuned);
    assert.match(html,/height:90pt/);
    assert.match(html,/height:30pt/);
    assert.match(html,/translate\(12pt, -6pt\)/);
    assert.match(html,/translate\(-8pt, -4pt\)/);
  }
  const plain=markup('receipt',voucher('receipt'),{...settings,stamp_url:'data:image/png;base64,AA',signature_url:'data:image/png;base64,BB'});
  assert.match(plain,/height:68pt/);
  assert.match(plain,/height:40pt/);
  assert.match(plain,/margin-inline-start:-8mm/);
  assert.doesNotMatch(plain,/translate\(/);
});
function pdfFixture({android=false,missing=false,invalid=false}={}){
  const downloads=[],native=[],requests=[],intervals=[],frames=[];
  const article={getAttribute:()=> '1',closest:()=>null,hasAttribute:()=>false,querySelectorAll:()=>[],outerHTML:'<article class="invoice-a4 invoice-page voucher-sheet" data-print-ready="1">Receipt allocations</article>',cloneNode(){return this;}};
  const printDoc={images:[],title:'Receipt',styleSheets:[],querySelectorAll:selector=>selector.includes('.invoice-a4')?[article]:[],querySelector:()=>article,fonts:{ready:Promise.resolve()}};
  const window={location:{origin:'https://office.test'},setTimeout:fn=>{fn();return 1;},clearTimeout(){},clearInterval(){},setInterval:fn=>{intervals.push(fn);return intervals.length;}};
  if(android)window.SjmrAndroid={saveFile:(...args)=>native.push(args)};
  const document={querySelectorAll:()=>[],createElement:tag=>{
    if(tag==='a')return {click(){downloads.push(this.download);},remove(){}};
    if(tag==='iframe'){const f={contentDocument:printDoc,style:{},setAttribute(){}};frames.push(f);return f;}
    return {style:{},setAttribute(){},appendChild(){},remove(){}};
  },body:{appendChild(){const tick=intervals.at(-1);setImmediate(()=>tick?.());}}};
  const api=load('src/lib/pdf-service.ts',{'@/lib/local-auth':{netSessionId:()=> 'company-a-session'}},{window,document,URL:{createObjectURL:()=> 'blob:test',revokeObjectURL(){}},fetch:async(url,init)=>{
    requests.push({url,init});if(url==='/sjmr-desktop.json')return {ok:true,json:async()=>({installed:true})};
    if(url==='/__desktop/pdf-warm')return {ok:true,json:async()=>({})};
    assert.equal(url,'/__desktop/save-pdf');return {ok:true,json:async()=>({ok:true,opened:false,...(missing?{}:{pdfBase64:Buffer.from(invalid?'NOT A PDF':'%PDF-1.4\nTest').toString('base64')})})};
  }});
  return {api,downloads,native,requests,frames};
}
test('receipt and every document PDF use the authenticated renderer and deliver directly to Android',async()=>{
  for(const kind of ['invoice','receipt','payment','proforma','quotation','credit-note','debit-note','purchase','purchase-order','delivery-note','journal','adjustment']){
    const f=pdfFixture({android:true});const result=await f.api.generateDocumentPdf({kind,id:'document-id',docNo:'DOC-123',open:true});
    assert.equal(result.ok,true,kind);assert.equal(f.native.length,1,kind);assert.equal(f.downloads.length,0);
    assert.equal(f.native[0][1],'application/pdf');assert.ok(f.native[0][2].includes('DOC-123'));
    const request=f.requests.find(r=>r.url==='/__desktop/save-pdf');assert.equal(request.init.headers['x-sjmr-net-session'],'company-a-session');assert.match(JSON.parse(request.init.body).html,/Receipt allocations/);
  }
});
test('browser PDF download still works and absent or invalid PDF bytes produce visible failure',async()=>{
  const f=pdfFixture();assert.equal((await f.api.saveReportPdf({filename:'Report.pdf',html:'Report'})).ok,true);assert.deepEqual(f.downloads,['Report.pdf']);
  for(const opts of [{missing:true},{invalid:true}]){const f=pdfFixture(opts);const result=await f.api.saveReportPdf({filename:'Receipt.pdf',html:'Receipt'});assert.equal(result.ok,false);assert.match(result.error,/could not open/);}
});
test('two document exports retain independent capture frames',async()=>{
  const f=pdfFixture({android:true});const res=await Promise.all([f.api.generateDocumentPdf({kind:'receipt',id:'r',docNo:'R'}),f.api.generateDocumentPdf({kind:'payment',id:'p',docNo:'P'})]);
  assert.equal(res.every(r=>r.ok),true);assert.equal(f.frames.length,2);
});
test('Android barcode Print opens the main-document preview instead of printing a child frame',()=>{
  const opened=[];const api=load('src/lib/barcode-label.ts',{'@/lib/report-export':{printHtml:(...x)=>opened.push(x)}},{window:{SjmrAndroid:{print(){}}},document:{}});
  api.printLabelDocument('<html>Labels</html>');assert.deepEqual(opened,[['Barcode labels','<html>Labels</html>']]);
});
function declaration(file,name){
  const source=fs.readFileSync(path.join(root,file),'utf8');const ast=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let found;
  function visit(n){if((ts.isFunctionDeclaration(n)&&n.name?.text===name)||(ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(ast)===name)))found=n.getText(ast);ts.forEachChild(n,visit);}
  visit(ast);assert.ok(found,name);return found.startsWith('export ')?found:'export '+found;
}
test('real receipt and payment print loaders forward saved allocations after their module permission check',async()=>{
  const row={id:'r1',receipt_no:'RV-1',payment_no:'PV-1',receipt_date:'2026-10-23',payment_date:'2026-10-23',customer_id:'c1',supplier_id:'s1',customer_name:'Customer',supplier_name:'Supplier',amount:100};
  const allocations=[{documentId:'i1',documentNo:'EXTERNAL-123',date:'2026-10-01',total:105,allocated:100}];
  const calls=[];const sql={query:async(q,p)=>{assert.deepEqual(JSON.parse(JSON.stringify(p)),['r1']);return [row];}};
  const globals={...appDb,withGeneralTax:async(s,kind,id,doc)=>doc,readVoucherBalances,voucherPartyBalances,parseDocLayouts:()=>({}),voucherPrintDescription:async(s,kind,design,r,input)=>input.saved,partyPhones:()=>'',partyAddress:()=>'',appSql:async()=>sql,getSettings:async()=>settings,settingsForDocument:async(sql,kind,id,s)=>s,requireModule:async(sql,user,module)=>{calls.push([user,module]);if(user==='denied')throw new Error('Permission denied');},voucherPrintAllocations:async(s,kind,r)=>{assert.equal(s,sql);assert.equal(r,row);return allocations;},authMiddleware:{},createServerFn(){const chain={middleware(){return chain;},validator(){return chain;},handler(fn){return fn;}};return chain;},paymentBillLabels:async()=>new Map(),supplierBillLabel:String,whtOfRow:()=>({whtAmount:0,withheld:[]})};
  const sales=load('src/lib/server/sales.ts',{},globals,declaration('src/lib/server/sales.ts','loadPrintDoc')+declaration('src/lib/server/sales.ts','getPrintDoc'));
  const receipt=await sales.getPrintDoc({data:{kind:'receipt',id:'r1'},context:{userId:'reader'}});assert.equal(receipt.doc.allocations,allocations);assert.deepEqual(calls[0],['reader','receipts']);
  await assert.rejects(()=>sales.getPrintDoc({data:{kind:'receipt',id:'r1'},context:{userId:'denied'}}),/Permission denied/);
  const purchase=load('src/lib/server/purchases.ts',{},globals,declaration('src/lib/server/purchases.ts','loadPurchasePrint'));
  const payment=await purchase.loadPurchasePrint(sql,'reader','payment','r1',settings);assert.equal(payment.doc.allocations,allocations);assert.deepEqual(calls.at(-1),['reader','vendorPayments']);
  await assert.rejects(()=>purchase.loadPurchasePrint(sql,'denied','payment','r1',settings),/Permission denied/);
});
test('explicit report PDF buttons create and deliver PDFs without opening print preview and expose renderer failures',async()=>{
  for(const fail of [false,true]){
    const events=[],saved=[],errors=[];
    const api=load('src/lib/report-pdf.ts',{'@/lib/resource-guard':{heavyJobBlocked:async()=>'',printSizeVerdict:()=>''},'@/lib/pdf-service':{saveReportPdf:async opts=>{saved.push(opts);return fail?{ok:false,error:'Renderer unavailable'}:{ok:true};}}},{window:{dispatchEvent:e=>events.push(e)}});
    api.exportReportPdf('Job ledger','<h1>Full detail</h1>',{onError:e=>errors.push(e)});await new Promise(r=>setImmediate(r));
    assert.equal(saved.length,1);assert.equal(events.length,0);assert.equal(saved[0].filename,'Job ledger.pdf');assert.equal(errors.length,Number(fail));
  }
});
test('inventory adjustment renders a capture-ready article with every stock and journal line',()=>{
  const ready=[];const row={reference:'ADJ-123',date:'2026-10-23',purpose:'COMPANY_USE',mode:'QTY',accountCode:'5001',status:'POSTED',lines:Array.from({length:230},(_,i)=>({itemId:String(i),code:`ITEM-${i}`,name:'Item',enteredQty:1,enteredUnit:'NOS',beforeQty:2,baseDelta:-1,afterQty:1,qtyCost:10,residual:0})),journal:[{code:'5001',name:'Expense',debit:10,credit:0},{code:'1001',name:'Stock',debit:0,credit:10}]};
  const api=load('src/components/adjustment-print.tsx',{'react':{useEffect:fn=>fn()},'@tanstack/react-query':{useQuery:()=>({data:row})},'@/lib/server/inventory-adjust':{},'@/lib/utils':{formatCurrency:String},'@/components/ui':{Button:'button'}});
  const html=renderToStaticMarkup(jsx.jsx(api.AdjustmentPrint,{id:'a',capture:true,onReady:v=>ready.push(v)}));assert.match(html,/data-print-ready="1"/);assert.match(html,/ITEM-229/);assert.match(html,/Expense/);assert.match(html,/Stock/);assert.deepEqual(ready,[true]);
});
test('Android cheque fallback uses the main-page preview without a hidden-frame Print call',()=>{
  const events=[];const api=load('src/components/cheque-print.tsx',{}, {isIphone:()=>false,window:{SjmrAndroid:{print(){}}},printHtml:(...args)=>events.push(args),setErr(){}},declaration('src/components/cheque-print.tsx','printChequeDocument'));
  api.printChequeDocument('<html>Cheque</html>',200,100);assert.equal(events.length,1);assert.equal(events[0][0],'Cheque');assert.equal(events[0][1],'<html>Cheque</html>');
});

test('PDF delivery waits for Android completion and reports failed saves',async()=>{
  let resolveSave;let started=false;
  const source=fs.readFileSync(path.join(root,'src/lib/pdf-service.ts'),'utf8');
  let native={saveFile:()=>{started=true;return new Promise(resolve=>{resolveSave=resolve;});}};
  const api=load('src/lib/pdf-service.ts',{'@/lib/local-auth':{netSessionId:()=>''}},{window:{SjmrAndroid:native,location:{origin:'https://office.test'}},fetch:async()=>({ok:true,json:async()=>({ok:true,pdfBase64:Buffer.from('%PDF-1.4\nTest').toString('base64')})})},source);
  let complete=false;const pending=api.saveDesktopPdfHtml({filename:'receipt.pdf',html:'<p>Receipt</p>'}).then(r=>{complete=true;return r;});
  await new Promise(r=>setImmediate(r));assert.equal(started,true);assert.equal(complete,false);
  resolveSave({ok:false,error:'Android storage is full'});
  const result=await pending;assert.equal(result.ok,false);assert.match(result.error,/Android storage is full/);
});

test('Android document and report print paths send the renderer PDF to printPdf, never saveFile',async()=>{
  const calls=[];
  const api=load('src/lib/pdf-service.ts',{'@/lib/local-auth':{netSessionId:()=> 'session'}},{window:{location:{origin:'https://office.test'},SjmrAndroid:{saveFile(){throw new Error('print must not save');},printPdf:async(...args)=>{calls.push(args);return {ok:true};}}},fetch:async(url)=>({ok:true,json:async()=>url==='/sjmr-desktop.json'?{installed:true}:{ok:true,pdfBase64:Buffer.from('%PDF-1.4\nFull report').toString('base64')}})});
  const result=await api.saveReportPdf({filename:'VAT details.pdf',html:'<p>All details</p>',print:true});
  assert.equal(result.ok,true);assert.equal(calls.length,1);assert.equal(calls[0][1],'application/pdf');assert.equal(calls[0][2],'VAT details.pdf');
});

test('Fix 771: payment voucher headings and party balance labels name the right party', () => {
  const settingsAr = { ...settings, invoice_lang: 'ar' };
  const base = { allocations: [{ documentId: 'i1', documentNo: 'INV-1', date: '2026-10-01', total: 2500, allocated: 2200, remainingBalance: 300 }], partyBefore: 500, partyBalance: 300 };
  const layouts = JSON.stringify({ on: true, vouchers: { receipt: { enabled: true, fields: { partyBefore: true, partyBalance: true } }, payment: { enabled: true, fields: { partyBefore: true, partyBalance: true } } } });
  const pay = markup('payment', voucher('payment', base), { ...settingsAr, invoice_doc_layouts: layouts });
  const rec = markup('receipt', voucher('receipt', base), { ...settingsAr, invoice_doc_layouts: layouts });
  assert.match(pay, /رصيد المورد قبل الترحيل/);
  assert.match(pay, /رصيد المورد بعد الترحيل/);
  assert.match(rec, /رصيد العميل قبل الترحيل/);
  assert.match(rec, /رصيد العميل بعد الترحيل/);
  assert.doesNotMatch(pay + rec, /رصيد الحساب/);
});

test('Fix 771: voucher wording is simple, with no word "allocated" in print or design names', () => {
  const doc = voucher('payment', { allocations: [{ documentId: 'b1', documentNo: 'BILL-1', date: '2026-10-01', total: 900, allocated: 800, remainingBalance: 100 }] });
  const layouts = JSON.stringify({ on: true, vouchers: { payment: { enabled: true, fields: { allocated: true, onAccount: true } } } });
  const html = markup('payment', doc, { ...settings, invoice_lang: 'en', invoice_doc_layouts: layouts });
  assert.match(html, /Supplier Invoice No/);
  assert.match(html, /Against invoices/);
  assert.doesNotMatch(html, /[Aa]llocat/);
  const { VOUCHER_FIELDS, VOUCHER_COLUMNS } = load('src/lib/voucher-design.ts');
  assert.doesNotMatch(JSON.stringify([...VOUCHER_FIELDS, ...VOUCHER_COLUMNS].map((entry) => entry[1])), /[Aa]llocat/);
});

test('a newly selected Professional look keeps optional print fields off and existing Professional designs keep them', () => {
  const { stringifyDocLayouts } = load('src/lib/doc-layouts.ts');
  const { voucherWithLook } = load('src/lib/voucher-design.ts');
  const doc = voucher('receipt', {
    customerTrn: 'PARTY-TAX-TEST', preparedBy: 'Operator Test',
    allocations: [{ documentId: 'i1', documentNo: 'INV-1', date: '2026-10-01', total: 2500, allocated: 2200, remainingBalance: 300 }],
  });
  const print = (design, signCompany = true) => markup('receipt', doc, {
    ...settings,
    vat_trn: 'COMPANY-TAX-TEST',
    invoice_print_opts: JSON.stringify({ signCompany }),
    invoice_doc_layouts: stringifyDocLayouts({ on: false, map: {}, vouchers: { receipt: design } }),
  });
  const newLook = voucherWithLook({}, true);
  assert.match(print(newLook), /<section class="voucher-amountbox">/);
  assert.doesNotMatch(print(newLook), /Invoice Balance|COMPANY-TAX-TEST|PARTY-TAX-TEST|Operator Test/);
  const legacy = print({ professional: true });
  for (const text of ['Invoice Balance', 'COMPANY-TAX-TEST', 'PARTY-TAX-TEST', 'Operator Test']) assert.ok(legacy.includes(text), text);

  const onlyTaxIds = print({ ...newLook, showTaxIds: true });
  assert.match(onlyTaxIds, /COMPANY-TAX-TEST/);
  assert.match(onlyTaxIds, /PARTY-TAX-TEST/);
  assert.doesNotMatch(onlyTaxIds, /Invoice Balance|Operator Test/);
  assert.match(print({ showPreparedBy: true }), /Operator Test/);
  assert.match(print({ showPreparedBy: true }, false), /Operator Test/);
  assert.doesNotMatch(print({ professional: true }, false), /Operator Test/);
  assert.match(print({ showInvoiceBalance: true }), /Invoice Balance/);
  assert.doesNotMatch(print({ professional: true, enabled: true, columns: ['document'] }), /Invoice Balance/);
  assert.doesNotMatch(print({ professional: true, showInvoiceBalance: false, showPreparedBy: false, showTaxIds: false }),
    /Invoice Balance|COMPANY-TAX-TEST|PARTY-TAX-TEST|Operator Test/);
});

test('one voucher draft changes layout and details together while preserving another window’s payment changes', () => {
  const { mergeDocLayoutChanges, parseDocLayouts, withVoucherLayout } = load('src/lib/doc-layouts.ts');
  const saved = { on: false, map: {}, vouchers: { receipt: { descriptionArabic: true }, payment: { professional: true } } };
  const draft = withVoucherLayout(saved, 'receipt', { minimal: true, design: { showTaxIds: true } });
  assert.equal(saved.minimalVouchers, undefined);
  assert.equal(saved.vouchers.receipt.showTaxIds, undefined);
  const otherWindow = withVoucherLayout(saved, 'payment', { minimal: true, design: { english: true } });
  const applied = parseDocLayouts(mergeDocLayoutChanges(saved, otherWindow, draft));
  assert.equal(applied.minimalVouchers.receipt, true);
  assert.equal(applied.minimalVouchers.payment, true);
  assert.equal(applied.vouchers.receipt.showTaxIds, true);
  assert.equal(applied.vouchers.payment.english, true);
  const reset = withVoucherLayout(applied, 'receipt', { minimal: false, design: undefined });
  const resetSaved = parseDocLayouts(mergeDocLayoutChanges(applied, applied, reset));
  assert.equal(resetSaved.minimalVouchers.receipt, undefined);
  assert.equal(resetSaved.vouchers.receipt, undefined);
  assert.equal(resetSaved.minimalVouchers.payment, true);
});
