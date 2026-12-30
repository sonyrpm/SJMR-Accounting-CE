import assert from 'node:assert/strict';
import { BROWSER_SKIP } from "./browser-available.mjs";
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import test,{after} from 'node:test';import {createRequire} from 'node:module';import {chromium} from 'playwright';
// Fix 458: pictures go to a folder every machine may write (GitHub's runner cannot write /workspace).
const SHOTS=process.env.SJMR_TEST_SCREENSHOTS||path.join(os.tmpdir(),'sjmr-test-shots');
const require=createRequire(import.meta.url),root=path.resolve(import.meta.dirname,'..');
const NAME='PAID restores the existing payment fields without posting before Save';
// Fix: one shared bundle and browser; each screen width is its own test so a slow PC cannot cancel the whole check.
let shared;
after(async()=>{const s=shared&&await shared.catch(()=>null);if(s){await s.browser.close();fs.rmSync(s.dir,{recursive:true,force:true});}});
const setup=()=>shared??=(async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sjmr-scan-purchase-'));
 const mocks={
  '@tanstack/react-router':`import React from 'react';export const useNavigate=()=>()=>{};export const Link=({children,...p})=>React.createElement('a',null,children);`,
  '@tanstack/react-query':`export const useQueryClient=()=>({invalidateQueries:async()=>{}});export const useQuery=()=>({data:[{code:'C1',name:'Cash one',isActive:true,accountKind:'cash'},{code:'C2',name:'Cash two',isActive:true,accountKind:'cash'},{code:'B1',name:'Bank one',isActive:true,accountKind:'bank'},{code:'B2',name:'Bank two',isActive:true,accountKind:'bank'}],isPending:false,isError:false});`,
  '@/lib/use-app':`export const useApp=()=>({can:(module,action)=>!(module==='inventory'&&action==='add'&&window.noInventoryAdd),staff:{role:'ADMIN'},settings:{currency:'AED',company_name:'Demo',auto_download_pdf:false,negative_stock_warn:false,price_lists_on:!!window.priceList,gst_doc_extras:false,allow_voucher_number_skip:window.allowVoucherSkip===true,receipt_numbering:window.manualVoucher?'manual':'auto',vendor_payment_numbering:window.manualVoucher?'manual':'auto'}});`,
  '@/lib/server/masters':`export const customersStamp=async()=>'';export const suppliersStamp=async()=>'';const customers=[{id:'customer1',name:'Demo Customer',code:'C1',customer_code:'C1',phone1:'050 1111111',city:'Ajman',address:'Warehouse 24, '+('Long industrial street details '.repeat(14)),balance:0},{id:'customer2',name:'Other City Match',customer_code:'C2',phone1:'050 2222222',city:'Ajman',address:'Warehouse 25',balance:0},{id:'customer3',name:'Different City',customer_code:'C3',city:'Dubai',address:'Other Road',balance:0}];export const listCustomers=async({data}={})=>customers.filter(row=>!data?.q||JSON.stringify(row).toLowerCase().includes(data.q.toLowerCase()));const vendors=[{id:'vendor1',name:'Demo Trading',supplier_code:'V1',phone:'06 1111111',mobile:'055 1111111',city:'Ajman',address:'Store 17, '+('Long supplier street details '.repeat(14))},{id:'vendor2',name:'Other Supplier',supplier_code:'V2',mobile:'055 2222222',city:'Dubai',address:'Store 22'}];export const listSuppliers=async({data}={})=>vendors.filter(row=>!data?.q||JSON.stringify(row).toLowerCase().includes(data.q.toLowerCase()));export const listItems=async()=>[{id:'item1',name:'Filter cartridge',code:'F1',unit:'PCS',cost_price:10,unit_price:10},{id:'item2',name:'Unrelated bolt',code:'B1',unit:'PCS',cost_price:20}];export const saveItem=async()=>({id:'new-item'});export const saveSettings=async({data})=>{window.scanTemplates=JSON.parse(data.bill_scan_templates);window.savedScanTemplates=data;};`,
  '@/lib/server/purchases':`export const listPurchaseOrders=async()=>[];export const findSupplierInvoice=async()=>({exists:false});export const savePurchase=async({data})=>{if(!data.supplierId)throw new Error('Vendor is required');window.purchaseAttempts=(window.purchaseAttempts||0)+1;if(window.failSave)throw Error('Synthetic save failure');window.purchasePayload=data;window.purchaseSuccesses=(window.purchaseSuccesses||0)+1;return {id:'saved-purchase'};};export const getPurchase=async()=>({});export const getPurchaseOrder=async()=>({items:[]});export const savePurchaseOrder=async()=>({id:'po'});`,
  '@/lib/server/sales':`export const getPrintDoc=async({data})=>{(window.exportFlags||=[]).push(data.draft);return{settings:{company_name:'Demo',currency:'AED',tax_regime:'AE'},doc:{quotationNo:'QT/1',quotationDate:'2026-11-19',customerName:'Customer',subtotal:0,vatAmount:0,totalAmount:0,quotation:{layoutMode:'professional'},items:[{description:'Pump',quantity:1,unitPrice:0,amount:0,vatAmount:0}]}};};export const getInvoice=async()=>({});export const getProforma=async()=>({});export const invoiceCopySource=async()=>window.copySource||({});export const saveInvoice=async({data})=>{window.invoiceAttempts=(window.invoiceAttempts||0)+1;if(window.failSave)throw Error('Synthetic save failure');window.invoicePayload=data;window.invoiceSuccesses=(window.invoiceSuccesses||0)+1;return {id:'saved-invoice',invoiceNo:'INV/1'};};export const saveProforma=async()=>{throw Error('Unexpected save')};`,
  '@/lib/resource-guard':`export const heavyJobBlocked=async()=>'';`,
  '@/lib/server/quotes':`export const getQuotation=async()=>window.quoteSource||({});export const listOpenProformas=async()=>[];export const listOpenQuotations=async()=>[];export const saveQuotation=async({data})=>{window.quotationPayload=data;return{id:'saved-quotation',quotationNo:'QT/1',quotationDate:data.quotationDate,normalizedItems:data.items.map(line=>({quantity:line.quantity,amount:line.quantity*line.unitPrice,vatAmount:0}))};};`,
  '@/lib/server/item-catalog':`export const listItemCategories=async()=>[{id:'cat1',name:'Services',prefix:'SV',nextNo:1,isActive:true,itemCount:0}];`,
  '@/lib/server/places':`export const listPlaces=async()=>[{id:'ajman',name:'Ajman',code:'AJM',isDefault:true,isActive:true}];`,
  '@/lib/server/income-accounts':`export const listPostableAccounts=async()=>[];`,
  '@/lib/server/gst-returns':`export const irnFile=async()=>({});export const ewayFile=async()=>({});`,
  '@/lib/server/gst-einvoice':`export const gstPortalStatus=async()=>({ready:false,enabled:false,canConfigure:false});export const gstPortalDocState=async()=>null;export const sendGstEinvoice=async()=>({ok:true});export const checkGstEinvoice=async()=>({ok:true,problems:[],notes:[]});export const generateEwayBill=async()=>({ok:true,message:"",ewayNo:"",ewayDate:"",validTill:""});export const saveGstPortalConfig=async()=>({ok:true});export const testGstPortal=async()=>({ok:true,message:''});`,
  '@/lib/server/gst-extra':`export const getGstExtra=async()=>({});export const saveGstExtra=async()=>({ok:true});`,
  '@/lib/server/ae-einvoice':`export const einvoiceFile=async()=>({});export const einvoiceApplies=async()=>({applies:false,notice:''});export const einvoiceReadiness=async()=>({});export const einvoiceSentState=async()=>null;export const markEInvoiceSent=async()=>({});export const unlockEInvoice=async()=>({ok:true});export const providerStatus=async()=>{throw new Error("off")};export const providerDocState=async()=>null;export const saveProviderConfig=async()=>({});export const testProvider=async()=>({ok:true,message:""});export const checkWithProvider=async()=>({ok:true,message:""});export const sendToProvider=async()=>({ok:true,message:""});export const refreshProviderStatus=async()=>({ok:true,message:""});export const creditReasonState=async()=>null;export const saveCreditReason=async()=>null;`,
  '@/lib/pintlint-client':`export const pintlintOffer=async()=>({enabled:false,max:0,used:0});export const checkWithPintlint=async()=>({ok:false,error:''});export const checkPintAe105=checkWithPintlint;export const forgetPintlintOffer=()=>{};`,
  '@/components/whatsapp-send':`export const WhatsAppSendButton=()=>null;export const WhatsAppSendMeButton=()=>null;`,
  '@/components/account-picker':`export const AccountPicker=()=>null;`,
  '@/lib/server/tax-rates':`export const listTaxRates=async()=>[{id:'tax-default',name:'Standard',rate:5,isActive:true,isDefault:true}];export const lineTaxDefault=async()=>({taxRateId:'',source:'document'});export const getTaxDefault=async()=>({taxRateId:''});export const setTaxDefault=async()=>({ok:true});`,
  '@/lib/server/bill-scanning':`export const billScanningStatus=async()=>({allowed:!window.revoked,enabled:true,configured:true,canConfigure:true,templates:window.scanTemplates||[]});export const scanBill=async()=>window.scanResponse||({text:'Supplier: Demo Trading\\nInvoice No: V-42\\nDate: 24/10/2026\\n| Description | Qty | Rate | Amount |\\n|---|---|---|---|\\n| Filter | 2 | 10.00 | 20.00 |\\n| Oil | 1 | 20.00 | 20.00 |\\nTotal: 42.00\\nTax: 2.00'});`,
  '@/lib/server/ledger':`export const listAccounts=async()=>[];export const listMoneyAccounts=async()=>[];`,
  '@/components/line-unit':`export const LineUnitSelect=()=>null;`,
  '@/components/job-picker':`export const useJobChoices=()=>({enabled:false,jobs:[]});export const JobSelect=()=>null;`,
  '@/lib/server/doc-numbers':`const numbers={receipt:'RV-00012',vendorPayment:'PV/0012',purchase:'PUR/0001'};export const previewNextNumber=async({data})=>({no:numbers[data.kind]||'',warning:''});export const skipNextVoucherNumber=async({data})=>{(window.skips||=[]).push(data);const skipped=numbers[data.kind];const no=data.kind==='receipt'?'RV-00013':'PV/0013';numbers[data.kind]=no;return {skipped,no,warning:''};};`,
  '@/components/price-memory':`export const PriceMemoryPanel=()=>null;export const takePriceLoad=()=>null;`,
  '@/lib/server/einvoice-inbox':`export const inboxDraft=async()=>({draft:{vendor:'',reference:'',date:'',total:'',tax:'',lines:[]},supplierId:'',supplierName:'',trn:'',currency:'AED',note:''});`,
  '@/lib/server/sale-facts':`export const saleFacts=async()=>({party:null,items:{}});`,
  '@/lib/server/last-invoice':`export const lastInvoice=async()=>window.lastInvoice||null;`,
  '@/lib/server/price-lists':`export const customerPrices=async({data})=>window.priceList&&data.customerId==='customer1'?{id:'pl',name:'Dealers',pct:-10,prices:{}}:null;`,
  '@/lib/server/price-memory':`export const latestCustomerPrice=async()=>({});export const latestVendorPrice=async()=>({});export const partyItemIds=async()=>[];`,
  '@/lib/confirm-transaction':`export const confirmTransactionSave=async()=>true;`,
  '@/lib/save-hold':`export const useSaveGate=()=>({hold:false,afterSuccess(){},afterError(){}});`,
  '@/lib/doc-refresh-client':`export const storeCommittedDetail=async()=>({});export const publishDocSaved=()=>{};`,
  '@/lib/whatsapp-client':`export const queuePostedWhatsApp=async()=>({});export const appendWhatsAppNote=s=>s;`,
  '@/lib/pdf-service':`export const generateDocumentPdf=async()=>({ok:true});`,
  '@/lib/print-preview':`export const openPrintPreview=()=>{};`,
 };
 const entry=path.join(dir,'entry.tsx');fs.writeFileSync(entry,`import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';import {PurchaseForm} from ${JSON.stringify(path.join(root,'src/components/purchase-form.tsx'))};import {InvoiceForm} from ${JSON.stringify(path.join(root,'src/components/invoice-form.tsx'))};import {markUiPrefsReady} from ${JSON.stringify(path.join(root,'src/lib/ui-prefs.ts'))};import{bindCompany}from ${JSON.stringify(path.join(root,'src/lib/company-binding.ts'))};import{rememberPaidPayment,readPaidPayment}from ${JSON.stringify(path.join(root,'src/lib/paid-payment.ts'))};markUiPrefsReady(true);bindCompany('company-a');window.setCompany=bindCompany;window.rememberPaid=rememberPaidPayment;window.readPaid=readPaidPayment;import{exportQuotation}from ${JSON.stringify(path.join(root,'src/lib/quotation-export.ts'))};window.exportTest=exportQuotation;import{PartySearch}from ${JSON.stringify(path.join(root,'src/components/party-search.tsx'))};import {ConfirmChoiceDialog} from ${JSON.stringify(path.join(root,'src/components/confirm-dialog.tsx'))};createRoot(document.getElementById('dialogs')).render(React.createElement(ConfirmChoiceDialog));const app=createRoot(document.getElementById('app'));let seq=0;const items=[{id:'demo-line',description:'Service work',quantity:2,unitPrice:10,amount:20,vatAmount:1}];window.mountKind=(kind,initial={},extra={})=>flushSync(()=>app.render(['bill','po'].includes(kind)?React.createElement(PurchaseForm,{key:++seq,kind,initial:{supplierId:'vendor1',supplierName:'Demo Trading',supplierInvNo:'SUP-1',items,...initial}}):React.createElement(InvoiceForm,{key:++seq,kind,receiptVoucherNos:initial.receiptVoucherNos,initial:{customerId:'customer1',customerName:'Demo Customer',items,...initial},...extra})));window.mountParty=kind=>app.render(React.createElement('div',{'data-party-mode':kind},React.createElement(PartySearch,{key:++seq,kind,value:'',onPick:(id,row)=>window.partyPicked={id,row}})));window.mountKind('invoice');`);
 const {rolldown}=await import('rolldown');const bundle=await rolldown({input:entry,platform:'browser',cwd:root,transform:{jsx:'react-jsx',define:{'process.env.NODE_ENV':'"test"'}},plugins:[{name:'scan-fixtures',resolveId(s){if(s in mocks)return '\0fixture:'+s;if(s.startsWith('@/')){const p=path.join(root,'src',s.slice(2));return fs.existsSync(p+'.tsx')?p+'.tsx':p+'.ts';}if(['react','react-dom','react-dom/client','react/jsx-runtime'].includes(s))return require.resolve(s);},load(id){if(id.startsWith('\0fixture:'))return mocks[id.slice(9)];}}]});const output=await bundle.generate({format:'iife'});await bundle.close();
 const browser=await chromium.launch({headless:true});
 const {compile}=await import('@tailwindcss/node');const {Scanner}=await import('@tailwindcss/oxide');
 const compiler=await compile(fs.readFileSync(path.join(root,'src/styles.css'),'utf8'),{base:path.join(root,'src'),onDependency(){}});
 const scanner=new Scanner({sources:[{base:root,pattern:'src/**/*.{ts,tsx}',negated:false}]});const css=compiler.build(scanner.scan());
 return {dir,output,browser,css};
})();
for(const width of [1366,390])for(const kind of ['invoice','bill'])test(`${NAME} (${kind}, ${width})`,{ skip: BROWSER_SKIP,timeout:90000},async()=>{
 const {output,browser,css}=await setup();const page=await browser.newPage({viewport:{width,height:900}}),errors=[];
 page.on('pageerror',error=>errors.push(error.message));await page.route('**/*',r=>r.request().url()==='http://paid.test/'?r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><div id="dialogs"></div>'}):r.abort());
 try{
  await page.goto('http://paid.test/');await page.addStyleTag({content:css});await page.addScriptTag({content:output.output[0].code});
  const manual = width === 390;
  await page.evaluate(({kind,manual})=>{window.manualVoucher=manual;window.rememberPaid('invoice',{method:'BANK_TRANSFER',account:'B1'},'company-a');window.rememberPaid('bill',{method:'CASH',account:'C1'},'company-a');window.mountKind(kind);},{kind,manual});
  const paid=page.getByRole('radio',{name:'Paid now',exact:true}),mode=page.getByRole('combobox',{name:kind==='invoice'?/^Payment/:/^Pay/});
  if(kind==='invoice'){
    for(const [count,net,vat,total] of [[1,'238.10','11.90','250.00'],[5,'1,190.48','59.52','1,250.00'],[7,'1,666.67','83.33','1,750.00']]){
      await page.evaluate(n=>window.mountKind('invoice',{items:Array.from({length:n},(_,i)=>({id:'line-'+i,description:'Inclusive service',quantity:1,unitPrice:250,unitPriceIncl:250,amount:238.1,vatAmount:11.9}))}),count);
      const rates=page.getByRole('spinbutton',{name:'Unit price incl. VAT',exact:true});
      await rates.last().waitFor();
      assert.equal(await rates.count(),count);
      assert.equal(await rates.first().inputValue(),'250');
      const summary=page.locator('dl').filter({has:page.getByText('Invoice total AED',{exact:true})});
      const amount=label=>summary.locator('dt').filter({hasText:label}).locator('..').locator('dd').innerText();
      const digits=s=>s.replace(/[^0-9.]/g,'');
      assert.equal(digits(await amount('Net before VAT')),digits(net));
      assert.equal(digits(await amount('Invoice total')),digits(total));
      assert.ok((await summary.locator('dd').allTextContents()).some(s=>digits(s)===digits(vat)));
    }
    await page.evaluate(()=>window.mountKind('invoice'));
  }
  await paid.waitFor();assert.equal(await paid.isChecked(),false);assert.equal(await mode.count(),0);
  await paid.check();assert.equal(await mode.inputValue(),kind==='invoice'?'BANK_TRANSFER':'CASH');assert.equal(await page.getByRole('combobox',{name:/^Cash \/ bank/}).inputValue(),kind==='invoice'?'B1':'C1');
  const manualField = page.getByRole('textbox',{name:kind==='invoice'?'Manual RV No':'Manual PV No'});
  const preview = page.getByText(kind==='invoice'?'RV-00012':'PV/0012',{exact:true});
  await (manual ? manualField : preview).waitFor();
  assert.equal(await page.evaluate(()=>window.invoiceAttempts||window.purchaseAttempts||0),0);
  await page.getByRole('radio',{name:'On credit',exact:true}).check();assert.equal(await mode.count(),0);assert.equal(await page.getByRole('combobox',{name:/^Cash \/ bank/}).count(),0);
  assert.equal(await manualField.count(),0);assert.equal(await preview.count(),0);
  await page.evaluate(()=>window.setCompany('company-b'));await paid.check();assert.equal(await mode.inputValue(),'CASH');assert.equal(await page.getByRole('combobox',{name:/^Cash \/ bank/}).inputValue(),'');
  await page.getByRole('radio',{name:'On credit',exact:true}).check();await page.evaluate(()=>window.setCompany('company-a'));await paid.check();
  const chosen=kind==='invoice'?'CARD':'BANK_TRANSFER';await mode.selectOption(chosen);await page.getByRole('combobox',{name:/^Cash \/ bank/}).selectOption('B2');
  if(manual) await manualField.fill('81');
  if(process.env.SJMR_TEST_SCREENSHOTS){fs.mkdirSync(process.env.SJMR_TEST_SCREENSHOTS,{recursive:true});const card=paid.locator('xpath=ancestor::div[contains(@class,"rounded-xl")][1]');await card.screenshot({path:path.join(process.env.SJMR_TEST_SCREENSHOTS,`paid-${kind}-${width}.png`)});}
  await page.evaluate(()=>{window.failSave=true});await page.locator('[data-sjmr-save="1"]').first().click();if(kind==='invoice')await page.getByRole('dialog').getByRole('button',{name:'Yes',exact:true}).click();await page.getByText('Synthetic save failure',{exact:true}).waitFor();
  assert.equal((await page.evaluate(kind=>window.readPaid(kind,'company-a'),kind)).method,kind==='invoice'?'BANK_TRANSFER':'CASH');
  await page.evaluate(()=>{window.failSave=false});await page.locator('[data-sjmr-save="1"]').first().click();if(kind==='invoice')await page.getByRole('dialog').getByRole('button',{name:'Yes',exact:true}).click();
  await page.waitForFunction(kind=>(kind==='invoice'?window.invoiceSuccesses:window.purchaseSuccesses)===1,kind);
  await page.waitForFunction(kind=>window.readPaid(kind,'company-a')?.account==='B2',kind);
  const payload=await page.evaluate(kind=>kind==='invoice'?window.invoicePayload:window.purchasePayload,kind);assert.equal(payload.paymentMethod,chosen);assert.equal(payload.cashAccount,'B2');
  assert.equal(payload.settleNow,true);
  assert.equal(payload[kind==='invoice'?'receiptNo':'paymentNo'],manual?'81':'');
  assert.equal(await page.evaluate(kind=>kind==='invoice'?window.invoiceSuccesses:window.purchaseSuccesses,kind),1);
  await page.evaluate(kind=>window.mountKind(kind),kind);await paid.waitFor();assert.equal(await paid.isChecked(),false);await paid.check();assert.equal(await mode.inputValue(),chosen);assert.equal(await page.getByRole('combobox',{name:/^Cash \/ bank/}).inputValue(),'B2');
  await page.evaluate(kind=>window.mountKind(kind,{id:'existing',paymentMethod:'BANK_TRANSFER',cashAccount:'B1'}),kind);await page.waitForTimeout(100);assert.equal(await paid.count(),0);assert.equal(await mode.inputValue(),'BANK_TRANSFER');
  await page.evaluate(kind=>window.mountKind(kind,{id:'settled',paymentMethod:'CREDIT',receiptVoucherNos:['RV-00012'],paymentVoucherNos:['PV/0012']}),kind);
  const savedNumber = page.getByRole('textbox',{name:kind==='invoice'?'Receipt voucher (RV) no':'Payment voucher (PV) no'});
  await savedNumber.waitFor();
  assert.equal(await savedNumber.inputValue(),kind==='invoice'?'RV-00012':'PV/0012');
  assert.equal(await savedNumber.evaluate(el=>el.readOnly),true);
  await page.evaluate(()=>window.mountKind('po'));await page.waitForTimeout(100);assert.equal(await paid.count(),0);
  assert.deepEqual(errors,[]);
 }catch(error){console.error('PAID fixture state',kind,width,(await page.locator('body').innerText()).slice(0,6000),await page.evaluate(()=>({invoiceAttempts:window.invoiceAttempts,purchaseAttempts:window.purchaseAttempts})),errors);throw error;}finally{await page.close();}
});

// Fix 942: a phone keyboard has no Ctrl key, so plain Enter starts a new line in the Extra box there; on a PC it is still Ctrl+Enter.
// Fix 943: the same box on purchase bills and orders.
for(const width of [1366,390])for(const kind of ['invoice','bill','po'])test(`Extra box (${kind}): new line with ${width===390?'Enter on a phone':'Ctrl+Enter on a PC'}`,{ skip: BROWSER_SKIP,timeout:90000},async()=>{
 const {output,browser,css}=await setup();const page=await browser.newPage({viewport:{width,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.request().url()==='http://paid.test/'?r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><div id="dialogs"></div>'}):r.abort());
 try{
  await page.goto('http://paid.test/');await page.addStyleTag({content:css});await page.addScriptTag({content:output.output[0].code});
  await page.evaluate((kind)=>window.mountKind(kind,{customerId:'customer1',supplierId:'vendor1',items:[{id:'l1',description:'Service',quantity:1,unitPrice:10,amount:10,vatAmount:.5}]}),kind);
  const phone=width===390,box=page.locator('textarea.doc-extra').first();
  if(!await box.count())await page.getByRole('button',{name:/^Details/}).first().click();
  await box.waitFor();assert.equal(await box.getAttribute('placeholder'),`${kind==='invoice'?'Optional extra':'Extra description'} (${phone?'Enter':'Ctrl+Enter'} = new line)`);
  const line=async()=>page.keyboard.press(phone?'Enter':'Control+Enter');
  await box.click();await line();await page.keyboard.type('Batch 12');await line();await page.keyboard.type('Exp 2027');
  assert.equal(await box.inputValue(),'\nBatch 12\nExp 2027');
  await box.evaluate(el=>el.setSelectionRange(6,6));await line();await page.keyboard.type('A');
  assert.equal(await box.inputValue(),'\nBatch\nA 12\nExp 2027','the cursor stays where the line was split');
  if(!phone){await page.keyboard.press('Enter');assert.equal(await box.inputValue(),'\nBatch\nA 12\nExp 2027','plain Enter on a PC adds nothing');}
  assert.equal(await page.locator('textarea.doc-extra').count(),1,'no new invoice line was added');
  if(process.env.SJMR_TEST_SCREENSHOTS)await page.screenshot({path:path.join(process.env.SJMR_TEST_SCREENSHOTS,`extra-${kind}-${width}.png`)});
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
});

for(const width of [1366,390])test(`quotation review is non-blocking, Office images start off, and units are preserved (${width})`,{ skip: BROWSER_SKIP,timeout:90000},async()=>{
 const {output,browser,css}=await setup();const page=await browser.newPage({viewport:{width,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.request().url()==='http://paid.test/'?r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><div id="dialogs"></div>'}):r.abort());
 try{
  await page.goto('http://paid.test/');await page.addStyleTag({content:css});await page.addScriptTag({content:output.output[0].code});
  await page.evaluate(()=>window.mountKind('quotation',{customerId:'',customerName:'',validUntil:'2000-01-01',quotation:{layoutMode:'professional'},items:[{id:'q-line',description:'Pump unit review',unitCode:'CAN',quantity:1,unitPrice:0,amount:0,vatAmount:0}]}));
  const review=page.locator('[data-quotation-review]');await review.getByRole('heading',{name:'Review before sending',exact:true}).waitFor();await review.getByText(/validity date has expired/).waitFor();await review.getByText(/Select the customer/).waitFor();
  await review.getByText('Review item quantities and units',{exact:true}).click();await review.getByText('Pump unit review: 1 CAN',{exact:true}).waitFor();
  await review.getByRole('button',{name:/validity date has expired/}).click();
  assert.equal(await page.locator('[data-quote-validity]').evaluate(el=>el===document.activeElement),true);
  const images=page.getByRole('checkbox',{name:'Include signature/stamp images in Word and Excel',exact:true});assert.equal(await images.isChecked(),false);await images.check();
  assert.equal(await page.locator('[data-sjmr-save="1"]').first().isEnabled(),true);await page.locator('[data-sjmr-save="1"]').first().click();await page.waitForFunction(()=>Boolean(window.quotationPayload));
  const payload=await page.evaluate(()=>window.quotationPayload);assert.equal(payload.quotation.pdfOptions.officeImages,true);assert.equal(payload.customerId,'');assert.equal(payload.items.length,1);assert.equal(payload.items[0].unitCode,'CAN');assert.equal(payload.items[0].unitPrice,0);
  if(width===1366){await page.evaluate(async()=>{await window.exportTest('saved','docx');await window.exportTest('saved','docx',true);});assert.deepEqual(await page.evaluate(()=>window.exportFlags),[false,true],'final output is the default; incomplete output must be explicit and is still server-gated');}
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);assert.deepEqual(errors,[]);fs.mkdirSync(SHOTS+'/quotation-improvements',{recursive:true});await review.screenshot({path:`${SHOTS}/quotation-improvements/review-${width}.png`});
 }finally{await page.close();}
});

for(const width of [1366,390])test(`party contact hints stay on one line and city filters every shared entry/search (${width})`,{ skip: BROWSER_SKIP,timeout:90000},async()=>{
 const {output,browser,css}=await setup();const page=await browser.newPage({viewport:{width,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.request().url()==='http://paid.test/'?r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><div id="dialogs"></div>'}):r.abort());
 try{
  await page.goto('http://paid.test/');await page.addStyleTag({content:css});await page.addScriptTag({content:output.output[0].code});
  const verify=async(customer)=>{
    const search=page.getByPlaceholder(/Search.*city.*address/).first();await search.waitFor();await search.fill('aJmAn');
    await page.waitForFunction(n=>document.querySelectorAll('[role="option"]').length===n,customer?2:1);
    await search.press('ArrowDown');
    assert.equal(await search.evaluate(el=>{
      const list=document.getElementById(el.getAttribute('aria-controls'));
      const option=document.getElementById(el.getAttribute('aria-activedescendant'));
      return Boolean(list && option && list.contains(option) && option.getAttribute('aria-selected')==='true');
    }),true);
    const hint=page.locator('.search-opt-party').first();await hint.waitFor();const text=await hint.textContent();assert.match(text,/Ajman/);assert.match(text,customer?/050 1111111/:/055 1111111/);assert.match(text,customer?/Warehouse 24/:/Store 17/);
    const bounds=await hint.evaluate(el=>({h:el.getBoundingClientRect().height,w:el.clientWidth,full:el.scrollWidth,space:getComputedStyle(el).whiteSpace,overflow:getComputedStyle(el).textOverflow}));assert.equal(bounds.space,'nowrap');assert.equal(bounds.overflow,'ellipsis');assert.ok(bounds.h<=17,JSON.stringify(bounds));assert.ok(bounds.full>bounds.w,'long address is visually clipped, not wrapped');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    fs.mkdirSync(SHOTS+'/party-details',{recursive:true});await page.locator('.search-select-menu').screenshot({path:`${SHOTS}/party-details/${customer?'customer':'vendor'}-${width}.png`});
    await page.locator('.search-select-menu [role="option"]').first().click();
  };
  for(const kind of ['invoice','proforma','quotation','bill','po']){
    await page.evaluate(kind=>window.mountKind(kind,{customerId:'',customerName:'',supplierId:'',supplierName:'',quotation:{layoutMode:'professional'}}),kind);
    try{await verify(!['bill','po'].includes(kind));}catch(error){console.error('Party search fixture',kind,width,(await page.locator('body').innerText()).slice(0,2200));throw error;}
  }
  for(const kind of ['customer','vendor']){await page.evaluate(kind=>window.mountParty(kind),kind);await page.locator(`[data-party-mode="${kind}"]`).waitFor();await verify(kind==='customer');assert.ok((await page.evaluate(()=>window.partyPicked)).id);}
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
});

test('Paid now skips the displayed voucher number only after confirmation', { skip: BROWSER_SKIP,timeout:90000}, async()=>{
 const {output,browser,css}=await setup();
 const page=await browser.newPage({viewport:{width:390,height:900}});
 await page.route('**/*',r=>r.request().url()==='http://paid.test/'?r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><div id="dialogs"></div>'}):r.abort());
 try {
  await page.goto('http://paid.test/');await page.addStyleTag({content:css});await page.addScriptTag({content:output.output[0].code});
  const paid=page.getByRole('radio',{name:'Paid now',exact:true});
  const skip=page.getByRole('button',{name:'Skip number',exact:true});
  await paid.check();
  await page.getByText('RV-00012',{exact:true}).waitFor();
  assert.equal(await skip.count(),0);

  for(const [kind,voucherKind,before,after] of [['invoice','receipt','RV-00012','RV-00013'],['bill','vendorPayment','PV/0012','PV/0013']]){
   await page.evaluate(kind=>{window.allowVoucherSkip=true;window.mountKind(kind);},kind);
   await paid.check();
   await page.getByText(before,{exact:true}).waitFor();
   await skip.click();
   const dialog=page.getByRole('dialog',{name:'Skip voucher number'});
   assert.match(await dialog.innerText(),/leave a gap/);
   await dialog.getByRole('button',{name:'Cancel',exact:true}).click();
   assert.equal(await page.evaluate(()=>window.skips?.length||0),kind==='invoice'?0:1);
   await skip.click();
   await dialog.getByRole('button',{name:'Skip number',exact:true}).click();
   await page.getByText(after,{exact:true}).waitFor();
   await page.getByText(before+' skipped.',{exact:true}).waitFor();
   const sent=await page.evaluate(()=>window.skips.at(-1));
   assert.equal(sent.kind,voucherKind);
   assert.equal(sent.expectedNo,before);
   assert.match(sent.docDate,/^\d{4}-\d{2}-\d{2}$/);
  }
  await page.evaluate(()=>{window.manualVoucher=true;window.mountKind('bill');});
  await paid.check();
  await page.getByRole('textbox',{name:'Manual PV No'}).waitFor();
  assert.equal(await skip.count(),0);
 } finally {await page.close();}
});

test('Petty cash bill keeps the gross amount, expense charge and payment account', { skip: BROWSER_SKIP, timeout: 90000 }, async () => {
  const { output, browser, css } = await setup();
  const page = await browser.newPage();
  try {
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<div id="app"></div><div id="dialogs"></div>' }));
    await page.goto('http://paid.test/');
    await page.addStyleTag({ content: css });
    await page.addScriptTag({ content: output.output[0].code });
    await page.evaluate(() => window.mountKind('bill', {
      paymentMethod: 'CASH', cashAccount: 'C1', chargeType: 'EXPENSE',
      pettyExpense: { entryId:'pc792', gross: 105, description: 'Petrol' },
    }));
    const account = page.getByRole('combobox', { name: /^Cash \/ bank/ });
    assert.equal(await account.inputValue(), 'C1');
    const save = page.locator('[data-sjmr-save="1"]').first();
    await account.selectOption('C2');
    await save.click();
    await page.getByText(/Match the petty cash amount/).first().waitFor();
    await account.selectOption('C1');
    await save.click();
    await page.waitForFunction(() => window.purchaseSuccesses === 1);
    const bill = await page.evaluate(() => window.purchasePayload);
    assert.equal(bill.pettyEntryId,"pc792");
    assert.equal(bill.totalAmount, 105);
    assert.equal(bill.vatAmount, 5);
    assert.equal(bill.items[0].unitPrice, 100);
    assert.equal(bill.chargeType, 'EXPENSE');
    assert.equal(bill.cashAccount, 'C1');
    assert.equal(bill.settleNow, true);
  } finally { await page.close(); }
});

test('Fix 936: a button puts the prices of the customer\'s price list on the lines; a customer without a list has none',{ skip: BROWSER_SKIP,timeout:60000},async()=>{
 const {output,browser,css}=await setup();const page=await browser.newPage({viewport:{width:1366,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.request().url()==='http://paid.test/'?r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><div id="dialogs"></div>'}):r.abort());
 try{
  await page.goto('http://paid.test/');await page.evaluate(()=>{window.priceList=true;});await page.addStyleTag({content:css});await page.addScriptTag({content:output.output[0].code});
  const line={id:'l1',itemId:'item1',description:'Filter cartridge',unitCode:'PCS',quantity:2,unitPrice:10,amount:20,vatAmount:1};
  await page.evaluate(l=>window.mountKind('invoice',{customerId:'customer1',customerName:'Demo Customer',items:[l]}),line);
  await page.locator('[data-price-list]').getByText('Dealers',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Use its prices on all lines',exact:true}).click();
  await page.locator('[data-sjmr-save="1"]').first().click();await page.getByRole('dialog').getByRole('button',{name:'Yes',exact:true}).click();
  await page.waitForFunction(()=>window.invoiceSuccesses===1);
  const sent=await page.evaluate(()=>window.invoicePayload);assert.equal(sent.items[0].unitPrice,9);assert.equal(sent.items[0].amount,18);
  await page.evaluate(l=>window.mountKind('invoice',{customerId:'customer2',customerName:'Other City Match',items:[l]}),line);
  await page.waitForTimeout(300);assert.equal(await page.locator('[data-price-list]').count(),0);
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
});

test('Fix 854: on the PC the last invoice is copied after a question, and a quotation becomes an invoice',{ skip: BROWSER_SKIP,timeout:60000},async()=>{
 const {output,browser,css}=await setup();const page=await browser.newPage({viewport:{width:1366,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.route('**/*',r=>r.request().url()==='http://paid.test/'?r.fulfill({contentType:'text/html',body:'<meta name="viewport" content="width=device-width,initial-scale=1"><div id="app"></div><div id="dialogs"></div>'}):r.abort());
 try{
  await page.goto('http://paid.test/');await page.addStyleTag({content:css});await page.addScriptTag({content:output.output[0].code});
  const lines=[{id:'s1',description:'Copied pump',extraDesc:'',quantity:2,unitPrice:100,amount:200,vatAmount:10}];
  await page.evaluate(()=>window.mountKind('invoice',{customerId:'',customerName:''}));
  const button=page.locator('[data-copy-last]');await button.click();await page.getByText('There is no invoice to copy yet.',{exact:true}).waitFor();
  await page.evaluate(items=>{window.lastInvoice={id:'last',no:'INV-9',date:'2026-12-01',customer:'Alpha',total:210};window.copySource={customerId:'c9',customerCode:'C9',customerName:'Alpha',customerPhone:'',customerTrn:'',customerAddress:'',discount:0,vatKind:'STANDARD',vatRatePct:5,items};},lines);
  await button.click();await page.getByText(/Copy invoice INV-9 of Alpha/).waitFor();
  await page.getByRole('button',{name:'Yes, copy',exact:true}).click();await page.getByText('Alpha',{exact:true}).first().waitFor();
  assert.equal(await page.evaluate(()=>window.invoiceAttempts||0),0,'nothing is saved by copying');
  await page.locator('[data-sjmr-save="1"]').first().click();await page.getByRole('dialog').getByRole('button',{name:'Yes',exact:true}).click();
  await page.waitForFunction(()=>window.invoiceSuccesses===1);
  let sent=await page.evaluate(()=>window.invoicePayload);
  assert.equal(sent.customerId,'c9');assert.equal(sent.items[0].description,'Copied pump');assert.equal(sent.items[0].quantity,2);assert.equal(sent.id||'','');
  await page.evaluate(items=>{window.quoteSource={id:'q7',quotationNo:'QT-7',customerId:'c9',customerCode:'C9',customerName:'Alpha',discount:0,vatKind:'STANDARD',vatRatePct:5,status:'DRAFT',items};window.mountKind('invoice',{customerId:'',customerName:''},{fromSource:{kind:'quotation',id:'q7'}});},lines);
  await page.getByText(/From quotation QT-7.*creates the tax invoice/).waitFor();
  assert.equal(await button.count(),0,'a form filled from a quotation does not offer another copy');
  if(process.env.SJMR_TEST_SCREENSHOTS)await page.screenshot({path:path.join(process.env.SJMR_TEST_SCREENSHOTS,'from-quotation.png')});
  await page.locator('[data-sjmr-save="1"]').first().click();await page.getByRole('dialog').getByRole('button',{name:'Yes',exact:true}).click();
  await page.waitForFunction(()=>window.invoiceSuccesses===2);
  sent=await page.evaluate(()=>window.invoicePayload);assert.equal(sent.quotationId,'q7');assert.equal(sent.proformaId,undefined);
  await page.evaluate(()=>window.mountKind('quotation'));await page.waitForTimeout(200);assert.equal(await button.count(),0,'only on a new invoice');
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
});
