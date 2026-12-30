// Community Fix 4: pressing the save button again must never make a second receipt, payment, debit note, advance or salary payment.
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { rolldown } from "rolldown";

const save = (name, value) => `${name}=async({data})=>{window.saved.push(data);return ${value}}`;
const mocks = {
  "@tanstack/react-router": "export const createFileRoute=()=>o=>({...o,useSearch:()=>({})}),useNavigate=()=>()=>{},Link=()=>null",
  "@tanstack/react-query": "export const useQuery=({queryKey})=>({data:queryKey[0]==='employees'?[{id:'e1',employeeCode:'E1',name:'Worker',active:true,isActive:true}]:[],refetch(){}})",
  "@/lib/use-app": "export const useApp=()=>({settings:{currency:'AED'},can:()=>true,staff:{role:'ADMIN'}})",
  "@/lib/save-hold": "export const useSaveGate=()=>({hold:false,afterSuccess(){},afterError(){}})",
  "@/lib/unsaved": "export const useDraftGuard=()=>{},useUnsavedGuard=()=>{}",
  "@/lib/doc-window": "export const openAppPath=async()=>'',closeCurrentSurface=async()=>{},guardNewWindowClick=()=>false",
  "@/lib/server/ledger": "export const listAccounts=async()=>[{code:'1000',name:'First',balance:999},{code:'1002',name:'Main bank',balance:75}],listMoneyAccounts=async()=>[]",
  "@/lib/server/sales": `export const customerInvoices=async()=>[],${save("saveReceipt", "{id:'r1',receiptNo:'RV-1'}")}`,
  "@/lib/server/purchases": `export const supplierPurchases=async()=>[],getPurchase=async()=>({}),listPurchases=async()=>[],listDebitNotes=async()=>[],deleteDebitNote=()=>{},${save("saveVendorPayment", "{id:'p1',paymentNo:'PV-1'}")},${save("saveDebitNote", "{id:'d1',debitNoteNo:'DN-1'}")}`,
  "@/lib/server/masters": "export const listSuppliers=async()=>[{id:'A',name:'A',supplier_code:'V1',balance:0}]",
  "@/lib/server/tax-rates": "export const listTaxRates=async()=>[{rate:5,isDefault:true,isActive:true}]",
  "@/lib/server/places": "export const listPlaces=async()=>[]",
  "@/lib/server/payroll": `export const listEmployees=async()=>[],listAdvances=async()=>[],listEmployeePayments=async()=>[],listPayrollRuns=async()=>[],employeePayables=async()=>({outstanding:900,runOutstanding:0}),postAdvance=()=>{},cancelAdvance=()=>{},deleteAdvance=()=>{},advanceHistory=()=>{},reverseAdvance=()=>{},reverseEmployeePayment=()=>{},deleteEmployeePayment=()=>{},cancelEmployeePayment=()=>{},${save("saveAdvance", "{id:'a1',advanceNo:'ADV-1'}")},${save("saveEmployeePayment", "{id:'s1',paymentNo:'SP-1'}")}`,
  "@/lib/coh-excel": "export const sendToCohExcel=()=>{},storedVoucherDescription=()=>''",
  "@/lib/whatsapp-client": "export const appendWhatsAppNote=()=>'',queuePostedWhatsApp=async()=>''",
  "@/lib/confirm-transaction": "export const confirmTransactionSave=async()=>true",
  "@/components/confirm-dialog": "export const confirmChoice=async()=>true",
  "@/components/phone-list": "export const useIsPhone=()=>false,PhoneCards=()=>null",
  "@/components/data-list": "export const DataList=()=>null,SortTh=()=>null,useListSort=()=>({})",
  "@/components/cheque-print": "export const PrintChequeButton=()=>null",
  "@/components/row-actions": "export const RowActions=()=>null",
  "@/components/new-doc-button": "export const NewDocButton=()=>null",
  "@/components/next-doc-hint": "export const NextDocHint=()=>null,useNextDocNo=()=>({no:'',next:''})",
  "@/components/sale-facts": "import React from 'react';export const PartyRow=()=>null,useSaleFacts=()=>({}),SaleFacts=()=>null,InvoicePick=()=>null",
  "@/lib/form-layout": "export const useFormClassic=()=>window.classicForm===true",
  "@/lib/books-changed-client": "export const useBooksChangedTick=()=>0",
  "@/lib/print-preview": "export const openPrintPreview=()=>{}",
  "@/components/default-description-field": "export const DefaultDescriptionField=()=>null",
  "@/components/whatsapp-send": "export const WhatsAppSendButton=()=>null,WhatsAppSendMeButton=()=>null",
  "@/components/job-picker": "export const useJobChoices=()=>({enabled:false,jobs:[]}),JobSelect=()=>null",
  "@/lib/hi-sec": "export const confirmHiSecDelete=async()=>null",
  "@/lib/report-pdf": "export const exportReportPdf=()=>{}",
  "@/lib/payroll-print": "export const advanceHistoryHtml=()=>''",
  "@/components/row-menu": "export const RowMenu=()=>null",
  "@/components/doc-ref-link": "export const TxnLink=()=>null",
  "@/components/list-column-resize": "export const ResizableListTable=()=>null",
  "@/components/alloc-list": "export const AllocList=()=>null",
  "@/components/money-accounts": "import React from 'react';export const MoneySelect=p=>React.createElement('button',{type:'button',onClick:()=>p.onChange('1002')},'cash-account'),useMoneyAccounts=()=>({})",
  "@/components/party-search": "import React from 'react';export const PartySearch=({onPick,onChange})=>React.createElement('button',{type:'button',onClick:()=>(onPick||onChange)('A',{id:'A',name:'A',balance:0})},'party')",
  "@/components/search-select": "import React from 'react';export const SearchSelect=({onChange})=>React.createElement('button',{type:'button',onClick:()=>onChange('A')},'party')",
};

test("Community Fix 4: a second press never saves the same money twice, and the label shows the chosen account's balance", async () => {
  const bundle = await rolldown({
    input: "save-once", platform: "browser", resolve: { alias: { "@": path.resolve("src") } },
    transform: { jsx: "react-jsx", define: { "process.env.NODE_ENV": '"test"' } },
    plugins: [{
      name: "save-once",
      resolveId: (id) => (id === "save-once" || Object.hasOwn(mocks, id) ? "\0" + id : undefined),
      load(id) {
        if (id === "\0save-once") return `
          import React from "react"; import {createRoot} from "react-dom/client";
          import {Route as receipt} from "@/routes/_authed/receipts/new"; import {Route as payment} from "@/routes/_authed/vendor-payments/new";
          import {Route as debit} from "@/routes/_authed/debit-notes/index"; import {Route as advance} from "@/routes/_authed/advances/index"; import {Route as salary} from "@/routes/_authed/employee-payments/index";
          window.saved=[]; createRoot(document.querySelector("#app")).render(React.createElement({receipt,payment,debit,advance,salary}[window.screenName].component));`;
        if (id.startsWith("\0")) return mocks[id.slice(1)];
      },
    }],
  });
  const code = (await bundle.generate({ format: "iife", codeSplitting: false })).output[0].code; await bundle.close();
  const browser = await chromium.launch();
  try {
    // CE Fix 7: the compact forms of the PC and the Classic ones
    for (const classic of [true, false]) for (const [screen, amount, button] of [["receipt", "Amount received", "Save receipt"], ["payment", "Amount paid", "Pay"], ["debit", "Amount (incl. VAT)", "Issue debit note"], ["advance", "Amount", "Save draft"], ["salary", "Amount", "Pay salary"]]) {
      const page = await browser.newPage({ viewport: { width: 1366, height: 900 } }); page.setDefaultTimeout(5000);
      const errors = []; page.on("pageerror", (e) => errors.push(e.message));
      await page.route("http://sjmr.test/", (r) => r.fulfill({ contentType: "text/html", body: '<div id="app"></div>' })); await page.goto("http://sjmr.test/"); await page.evaluate(([s, c]) => { window.screenName = s; window.classicForm = c; }, [screen, classic]); await page.addScriptTag({ content: code });
      if (!["receipt", "payment"].includes(screen) && !(screen === "debit" && !classic)) await page.locator("select").first().selectOption({ index: 1 }); else await page.getByText("party", { exact: true }).first().click();
      const money = screen === "receipt" || screen === "payment";
      if (money) {
        assert.equal(await page.getByText(/^Cash account ·/).count(), 0, `${screen}: no account chosen, no balance shown`);
        await page.getByText("cash-account").click(); await page.getByText(/account · balance .*75\.00/).waitFor();
      }
      await page.getByLabel(amount, { exact: true }).fill("100");
      const press = page.getByRole("button", { name: button, exact: true }); await press.click();
      await page.waitForFunction(() => window.saved.length === 1); await page.waitForTimeout(100);
      if (money) {
        const again = page.getByRole("button", { name: "Saved", exact: true }); assert.equal(await again.isDisabled(), true, screen);
        assert.equal(await page.getByLabel(amount, { exact: true }).isDisabled(), true, `${screen}: the saved voucher is not changed here`);
        await again.evaluate((b) => b.click());
      } else {
        assert.equal(await page.getByLabel(amount, { exact: true }).inputValue(), "", screen);
        if (!(await press.isDisabled())) await press.click();
      }
      await page.waitForTimeout(150);
      const saved = await page.evaluate(() => window.saved.filter((s) => s.amount > 0));
      assert.equal(saved.length, 1, `${screen}: saved ${saved.length} times`); assert.equal(saved[0].amount, 100); assert.deepEqual(errors, [], screen);
      await page.close();
    }
  } finally { await browser.close(); }
});
