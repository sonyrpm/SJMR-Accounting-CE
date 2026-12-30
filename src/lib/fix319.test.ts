// Fix 319: Print preview "Delivery note" rules and wiring.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { deliveryBoxState, plannedDoNo, previewDeliveryDoc } from "./delivery-with-invoice.ts";
import { toSheet } from "./print-doc.ts";

test("the box shows for tax invoices only and explains when it cannot be ticked", () => {
  assert.equal(deliveryBoxState({ kind: "receipt", canAdd: true }).show, false);
  assert.equal(deliveryBoxState({ kind: "quotation", canAdd: true }).show, false);
  assert.deepEqual(deliveryBoxState({ kind: "invoice", status: "UNPAID", canAdd: true }), { show: true, disabled: false, reason: "" });
  const noRight = deliveryBoxState({ kind: "invoice", status: "PAID", canAdd: false });
  assert.equal(noRight.disabled, true);
  assert.match(noRight.reason, /right to add delivery notes/);
  for (const status of ["CANCELLED", "void", "Reversed"]) {
    const s = deliveryBoxState({ kind: "invoice", status, canAdd: true });
    assert.equal(s.disabled, true);
    assert.match(s.reason, /no delivery note/);
  }
});

test("the preview before the note is made: invoice customer and lines, no money, planned number", () => {
  assert.equal(plannedDoNo(" 2026/102 "), "DO-2026/102");
  const doc = previewDeliveryDoc({
    invoiceNo: "2026/102", invoiceDate: "2026-11-14", customerName: "Saeed", totalAmount: 1050,
    items: [{ description: "ANTISCALANT S888", quantity: 4, unitPrice: 190.48, amount: 761.9, vatAmount: 38.1 }],
  }, plannedDoNo("2026/102"));
  const sheet = toSheet("delivery-note", doc);
  assert.equal(sheet.no, "DO-2026/102");
  assert.equal(sheet.invoiceNo, "2026/102");
  assert.equal(sheet.customerName, "Saeed");
  assert.equal(sheet.totalAmount, 0);
  assert.deepEqual(sheet.items.map((i) => [i.description, i.quantity, i.unitPrice, i.amount, i.vatAmount]), [["ANTISCALANT S888", 4, 0, 0, 0]]);
});

test("wiring: off by default, made only on Print / Save PDF, same PDF, never half printed", () => {
  const host = fs.readFileSync(new URL("../components/print-preview-host.tsx", import.meta.url), "utf8");
  assert.match(host, /setWithDo\(false\);\s*setDoId\(""\);/, "box off every time the preview opens");
  assert.match(host, /ensureDeliveryNote\(\{ data: \{ invoiceId: job\.id \} \}\)/);
  assert.doesNotMatch(host, /onChange=\{[^}]*ensureDeliveryNote/, "ticking alone makes nothing");
  assert.match(host, /const also = await prepareDo\(\);[\s\S]*also,/, "PDF carries the delivery note");
  assert.match(host, /beforePrint=\{withDo \? prepareDo : /, "Print at office too");
  assert.match(host, /waitSheetReady\(\(\) => \(doRef\.current\?\.getAttribute\("data-do-id"\) === made\?\.id/, "waits for the real note");
  assert.match(host, /if \(!withDo\) \{ window\.print\(\); return; \}/, "box off = print as before");
  const pdf = fs.readFileSync(new URL("./pdf-service.ts", import.meta.url), "utf8");
  assert.match(pdf, /async function documentHtml\(kind: string, id: string, title = "", also: AlsoPrint\[\] = \[\]\)/);
  assert.match(pdf, /const body = \[await captureBody\(doc, origin\), \.\.\.extra\.map\(\(part\) => part\.body\)\]\.join\(""\);/);
  const office = fs.readFileSync(new URL("../components/print-at-office.tsx", import.meta.url), "utf8");
  assert.match(office, /Nothing was printed\./);
});
