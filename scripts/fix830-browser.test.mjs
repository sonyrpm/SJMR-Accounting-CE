import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright";
import { rolldown } from "rolldown";

test("Fix 830: receipts and payments clear stale allocations and recover from failed party changes", async () => {
  const mocks = {
    "@tanstack/react-router":
      "export const createFileRoute=()=>o=>({...o,useSearch:()=>({})}),useNavigate=()=>()=>{}",
    "@/lib/use-app": "export const useApp=()=>({settings:{},can:()=>true})",
    "@/lib/save-hold": "export const useSaveGate=()=>({hold:false})",
    "@/lib/unsaved": "export const useDraftGuard=()=>{}",
    "@/lib/doc-layouts": "export const parseDocLayouts=()=>({})",
    "@/lib/server/ledger": "export const listAccounts=async()=>[];export const listMoneyAccounts=async()=>[]",
    "@/lib/server/sales": "export const customerInvoices=()=>window.request(),saveReceipt=()=>{}",
    "@/lib/server/purchases":
      "export const supplierPurchases=()=>window.request(),saveVendorPayment=()=>{},getPurchase=()=>{}",
    "@/lib/coh-excel": "export const sendToCohExcel=()=>{},storedVoucherDescription=()=>{}",
    "@/lib/whatsapp-client": "export const appendWhatsAppNote=()=>{},queuePostedWhatsApp=()=>{}",
    "@/lib/confirm-transaction": "export const confirmTransactionSave=()=>{}",
    "@/components/phone-list": "export const useIsPhone=()=>innerWidth<640",
    "@/components/list-column-resize":
      'import React from "react";export const ResizableListTable=p=>React.createElement("table",null,p.children)',
    "@/components/confirm-dialog": "export const confirmChoice=()=>{}",
    "@/components/cheque-print": "export const PrintChequeButton=()=>null",
    "@/components/row-actions": "export const RowActions=()=>null",
    "@/components/next-doc-hint": "export const NextDocHint=()=>null;export const useNextDocNo=()=>({no:''})",
    "@/components/default-description-field": "export const DefaultDescriptionField=()=>null",
    "@/components/whatsapp-send":
      "export const WhatsAppSendButton=()=>null,WhatsAppSendMeButton=()=>null",
    "@/components/money-accounts": "export const MoneySelect=()=>null,useMoneyAccounts=()=>({})",
    "@/components/money-doc-frame": `import React from "react"; export const MoneyDocFrame=p=>React.createElement("div",null,p.save,p.actions,p.party,p.allocations),MoneyFacts=()=>null,PartyPick=p=>p.children,partyInfo=()=>"",useAccountBalance=()=>null`,
    "@/components/party-search": `import React from "react";export const PartySearch=({onPick})=>["A","B","C"].map(id=>React.createElement("button",{key:id,onClick:()=>onPick(id,{id,name:id,balance:100})},id))`,
  };
  const bundle = await rolldown({
    input: "party-entry",
    platform: "browser",
    resolve: { alias: { "@": path.resolve("src") } },
    transform: { jsx: "react-jsx", define: { "process.env.NODE_ENV": '"test"' } },
    plugins: [
      {
        name: "party-fixture",
        resolveId(id) {
          if (id === "party-entry" || Object.hasOwn(mocks, id)) return "\0" + id;
        },
        load(id) {
          if (id === "\0party-entry")
            return `
          import React from "react";
          import {createRoot} from "react-dom/client";
          import {Route as receipt} from "@/routes/_authed/receipts/new";
          import {Route as payment} from "@/routes/_authed/vendor-payments/new";
          window.requests=[];window.request=()=>new Promise((resolve,reject)=>window.requests.push({resolve,reject}));
          createRoot(document.querySelector("#app")).render(React.createElement((window.payment?payment:receipt).component));
        `;
          if (id.startsWith("\0")) return mocks[id.slice(1)];
        },
      },
    ],
  });
  const built = await bundle.generate({ format: "iife", codeSplitting: false });
  await bundle.close();
  const browser = await chromium.launch();
  try {
    for (const payment of [false, true]) {
      const page = await browser.newPage({
        viewport: { width: payment ? 390 : 1366, height: 844 },
      });
      page.setDefaultTimeout(5000);
      await page.setContent('<div id="app"></div>');
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.evaluate((flag) => (window.payment = flag), payment);
      await page.addScriptTag({ content: built.output[0].code });
      const click = (name) => page.getByText(name, { exact: true }).click();
      const waitFor = (n) => page.waitForFunction((i) => window.requests.length === i, n);
      await click("A");
      await waitFor(1);
      await page.evaluate(() =>
        window.requests[0].resolve([
          { id: "old", invoiceNo: "OLD", supplierInvNo: "OLD", balance: 100, date: "2026-12-01" },
        ]),
      );
      await page.getByText("OLD", { exact: true }).waitFor();
      await click("B");
      await waitFor(2);
      assert.equal(await page.getByText("OLD", { exact: true }).count(), 0);
      await click("C");
      await waitFor(3);
      await page.evaluate(() => {
        window.requests[2].reject(new Error("Offline"));
        window.requests[1].resolve([]);
      });
      await page.getByText(/Could not load outstanding/).waitFor();
      assert.equal(
        await page
          .getByRole("button", { name: payment ? "Pay" : "Save receipt", exact: true })
          .isDisabled(),
        true,
      );
      await click("Retry");
      await waitFor(4);
      await page.evaluate(() =>
        window.requests[3].resolve(
          Array.from({ length: 51 }, (_, i) => ({
            id: String(i),
            invoiceNo: "N-" + i,
            supplierInvNo: "N-" + i,
            balance: 100,
            date: "2026-11-01",
          })),
        ),
      );
      await click("Next");
      await page.getByText("N-50", { exact: true }).waitFor();
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
