// Fix 864: a typed amount of a new receipt or payment stays; the ticked documents are paid out of it.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { chromium } from "playwright";
import { rolldown } from "rolldown";

test("Fix 864: a typed amount never changes when documents are ticked; without one the ticks add it up", async () => {
  const mocks = {
    "@tanstack/react-router":
      "export const createFileRoute=()=>o=>({...o,useSearch:()=>({})}),useNavigate=()=>()=>{}",
    "@/lib/use-app": "export const useApp=()=>({settings:{},can:()=>true})",
    "@/lib/save-hold": "export const useSaveGate=()=>({hold:false,afterSuccess(){},afterError(){}})",
    "@/lib/unsaved": "export const useDraftGuard=()=>{}",
    "@/lib/doc-layouts": "export const parseDocLayouts=()=>({})",
    "@/lib/server/ledger": "export const listAccounts=async()=>[];export const listMoneyAccounts=async()=>[]",
    "@/lib/server/sales": 'export const customerInvoices=async()=>window.docs,saveReceipt=async({data})=>{window.saved.push(data);return {id:"r1",receiptNo:"RV-1"}}',
    "@/lib/server/purchases":
      'export const supplierPurchases=async()=>window.docs,saveVendorPayment=async({data})=>{window.saved.push(data);return {id:"p1",paymentNo:"PV-1"}},getPurchase=()=>{}',
    "@/lib/coh-excel": "export const sendToCohExcel=()=>{},storedVoucherDescription=()=>{}",
    "@/lib/whatsapp-client": "export const appendWhatsAppNote=()=>'',queuePostedWhatsApp=async()=>''",
    "@/lib/confirm-transaction": "export const confirmTransactionSave=async()=>true",
    "@/components/phone-list": "export const useIsPhone=()=>innerWidth<640",
    "@/components/list-column-resize":
      'import React from "react";export const ResizableListTable=p=>React.createElement("table",null,p.children)',
    "@/components/confirm-dialog": "export const confirmChoice=async()=>true",
    "@/components/cheque-print": "export const PrintChequeButton=()=>null",
    "@/components/row-actions": "export const RowActions=()=>null",
    "@/components/next-doc-hint": "export const NextDocHint=()=>null;export const useNextDocNo=()=>({no:''})",
    "@/components/default-description-field": "export const DefaultDescriptionField=()=>null",
    "@/components/whatsapp-send":
      "export const WhatsAppSendButton=()=>null,WhatsAppSendMeButton=()=>null",
    "@/components/money-accounts": 'import React from "react";export const MoneySelect=p=>React.createElement("button",{onClick:()=>p.onChange("1002")},"cash-account"),useMoneyAccounts=()=>({})',
    "@/components/money-doc-frame": `import React from "react"; export const MoneyDocFrame=p=>React.createElement("div",null,p.save,p.party,p.fields.amount,p.fields.discount,p.fields.account,p.allocations,p.alerts,React.createElement("pre",{id:"rows"},JSON.stringify(p.rows.map(r=>r.value)))),MoneyFacts=()=>null,PartyPick=p=>p.children,partyInfo=()=>"",useAccountBalance=()=>null`,
    "@/components/party-search": `import React from "react";export const PartySearch=({onPick})=>["A","B","C"].map(id=>React.createElement("button",{key:id,onClick:()=>onPick(id,{id,name:id,balance:2680.25})},id))`,
  };
  const bundle = await rolldown({
    input: "party-entry",
    platform: "browser",
    resolve: { alias: { "@": path.resolve("src") } },
    transform: { jsx: "react-jsx", define: { "process.env.NODE_ENV": '"test"' } },
    plugins: [
      {
        name: "typed-fixture",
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
          window.saved=[];window.docs=[["n","NEW",1050,"2026-12-01"],["o","OLD",1630.25,"2026-09-01"]].map(([id,no,balance,date])=>({id,invoiceNo:no,supplierInvNo:no,balance,total:balance,date}));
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
    for (const [payment, width, classic] of [[false, 1366, false], [true, 390, false], [false, 1366, true], [true, 1366, false]]) {
      const where = `${payment ? "payment" : "receipt"} ${width}${classic ? " classic" : ""}`;
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("http://sjmr.test/", (route) => route.fulfill({ contentType: "text/html", body: '<div id="app"></div>' }));
      const open = async () => {
        await page.goto("http://sjmr.test/");
        await page.evaluate(([p, c]) => { window.payment = p; if (c) localStorage.setItem("sjmr.form-classic", "1"); }, [payment, classic]);
        await page.addScriptTag({ content: built.output[0].code });
        await page.getByText("A", { exact: true }).click();
        await page.getByText("OLD", { exact: true }).waitFor();
      };
      const amount = page.getByLabel(payment ? "Amount paid" : "Amount received"), discount = page.getByLabel(payment ? "Discount" : "Settlement discount");
      const row = (no) => page.locator(width < 640 ? "[data-alloc-cards] > div" : "tbody tr").filter({ hasText: no });
      const tick = (no) => row(no).locator("input[type=checkbox]"), box = (no) => row(no).locator("input[type=number]");
      const state = async () => [await amount.inputValue(), await box("OLD").inputValue(), await box("NEW").inputValue()];
      const full = page.getByText(/The amount is fully used/);

      // nothing typed: as before, the ticks add the amount up
      await open();
      await tick("NEW").click(); assert.deepEqual(await state(), ["1050", "", "1050"], where);
      await tick("OLD").click(); assert.deepEqual(await state(), ["2680.25", "1630.25", "1050"], where);
      await tick("OLD").click(); assert.deepEqual(await state(), ["1050", "", "1050"], where);
      await discount.fill("50"); assert.equal(await amount.inputValue(), "1000", where);
      await box("NEW").fill("900"); assert.deepEqual(await state(), ["850", "", "900"], where);

      // typed: it stays, the ticked documents share it, the rest is an advance
      await open();
      await amount.fill("2000");
      await tick("NEW").click(); assert.deepEqual(await state(), ["2000", "", "1050"], where);
      assert.match(await page.locator("#rows").innerText(), /950\.00/, where);
      await tick("OLD").click(); assert.deepEqual(await state(), ["2000", "950", "1050"], where); assert.equal(await full.count(), 1, where);
      await tick("NEW").click(); assert.deepEqual(await state(), ["2000", "950", ""], where); assert.equal(await full.count(), 0, where);
      await box("OLD").fill("1200"); assert.deepEqual(await state(), ["2000", "1200", ""], where);
      await tick("NEW").click(); assert.deepEqual(await state(), ["2000", "1200", "800"], where);
      await box("OLD").fill("1300"); assert.deepEqual(await state(), ["2000", "1200", "800"], `${where}: a line cannot take more than the money`);
      // the discount pays the part that is still open, and goes back when it is removed
      await discount.fill("30"); assert.deepEqual(await state(), ["2000", "1230", "800"], where);
      await discount.fill(""); assert.deepEqual((await state())[0], "2000", where);
      const [, a, b] = await state(); assert.equal(Number(a) + Number(b), 2000, where);
      await tick("OLD").click(); await tick("NEW").click(); assert.deepEqual(await state(), ["2000", "", ""], where);
      if (!classic) {
        await page.getByRole("button", { name: "Tick all" }).click(); assert.deepEqual(await state(), ["2000", "1630.25", "369.75"], where); assert.equal(await full.count(), 1, where);
        await page.getByRole("button", { name: "Clear" }).click(); assert.deepEqual(await state(), ["2000", "", ""], where);
        await page.getByRole("button", { name: "Oldest first" }).click(); assert.deepEqual(await state(), ["2000", "1630.25", "369.75"], where);
        await page.getByRole("button", { name: "Clear" }).click();
      }
      // no money left: the second one is not ticked and the screen says why
      await amount.fill("500"); await tick("OLD").click(); await tick("NEW").click();
      assert.deepEqual(await state(), ["500", "500", ""], where); assert.equal(await tick("NEW").isChecked(), false, where); assert.equal(await full.count(), 1, where);
      // emptied: the ticks add it up again
      await amount.fill(""); await tick("NEW").click(); assert.deepEqual(await state(), ["1550", "500", "1050"], where);
      // what is saved is what is on the screen
      await amount.fill("1800"); await page.getByText("cash-account").click();
      await page.getByRole("button", { name: payment ? "Pay" : "Save receipt", exact: true }).click();
      await page.waitForFunction(() => window.saved.length === 1);
      const saved = await page.evaluate(() => window.saved[0]);
      assert.equal(saved.amount, 1800, where); assert.deepEqual(saved.allocations.toSorted((x, y) => x.id.localeCompare(y.id)), [{ id: "n", amount: 1050 }, { id: "o", amount: 500 }], where);
      assert.deepEqual(errors, [], where);
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
