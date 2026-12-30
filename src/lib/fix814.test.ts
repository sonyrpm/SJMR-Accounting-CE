import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { cohSendError, cohSendSummary, olderUnsentText, sendingLabel, sendTabLabel, workbookOpen } from "./coh-send-alerts.ts";
import { cohUnsent, cohUnsentText } from "./petty-phone.ts";
// Fix 814: COH Excel send messages (Send list and phone petty cash cards). The screens are proved in the browser tests.
const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("Fix 814: an open workbook says where to close it and how to retry", () => {
  assert.equal(workbookOpen("This Excel file is currently open. Please close it before sending."), true);
  assert.equal(workbookOpen("Enter the COH PDC sheet name in Settings before sending."), false);
  assert.match(cohSendError("This Excel file is currently open. Please close it before sending."), /open on the main PC.*Retry failed/);
  assert.equal(cohSendError("Enter the COH PDC sheet name in Settings before sending."), "Enter the COH PDC sheet name in Settings before sending.", "other reasons are shown as they are");
  assert.equal(cohSendError(""), "Could not send to COH Excel.");
});

test("Fix 814: progress, tab count and the group result", () => {
  assert.equal(sendingLabel(0, 10), "Sending 1 of 10…");
  assert.equal(sendingLabel(9, 10), "Sending 10 of 10…");
  assert.equal(sendingLabel(0, 1), "Sending…");
  assert.equal(sendTabLabel(12), "Send list · 12");
  assert.equal(sendTabLabel(0), "Send list");
  assert.equal(sendTabLabel(null), "Send list");
  const list = [{ id: "a", voucherNo: "RV-1" }, { id: "b", voucherNo: "RV-2" }, { id: "c", voucherNo: "RV-3" }, { id: "d", voucherNo: "RV-4" }];
  const all = cohSendSummary(list, { a: "Sent", b: "Sent", c: "Sent", d: "Sent" });
  assert.equal(all.text, "4 sent"); assert.equal(all.tone, "success");
  const mixed = cohSendSummary(list, { a: "Sent", b: "Cheque number missing", c: "This Excel file is currently open. Please close it before sending." });
  assert.equal(mixed.text, "1 sent · 2 failed · 1 not tried");
  assert.equal(mixed.tone, "warn");
  assert.deepEqual(mixed.failed.map((f) => f.voucherNo), ["RV-2", "RV-3"]);
  assert.match(mixed.failed[1].reason, /open on the main PC/);
  assert.equal(cohSendSummary(list.slice(0, 1), { a: "Locked" }).tone, "danger", "nothing sent");
});

test("Fix 814: vouchers dated before the From date are counted in plain words", () => {
  assert.equal(olderUnsentText(5, "receipt", "2026-11-19"), "5 receipts dated before 2026-11-19 are not sent to COH Excel.");
  assert.equal(olderUnsentText(1, "payment", "2026-11-19", () => "19/11/2026"), "1 vendor payment dated before 19/11/2026 is not sent to COH Excel.");
  assert.equal(olderUnsentText(0, "receipt", "2026-11-19"), "");
  assert.equal(olderUnsentText(3, "receipt", ""), "", "no From date: nothing is outside the list");
});

test("Fix 814: phone petty cash shows which handovers still need sending", () => {
  const base = { kind: "RECEIVED", postId: "", voucherId: "v1", fromAccount: "9101", cohSentAt: "" };
  assert.equal(cohUnsent(base, true), true);
  assert.equal(cohUnsent(base, false), false, "COH Excel off: no mark");
  assert.equal(cohUnsent({ ...base, cohSentAt: "2026-12-01" }, true), false);
  assert.equal(cohUnsent({ ...base, kind: "PAID" }, true), false, "expenses do not go to COH from the sheet");
  assert.equal(cohUnsent({ ...base, voucherId: "" }, true), false);
  assert.equal(cohUnsent({ ...base, kind: "RETURNED" }, true), true);
  assert.equal(cohUnsentText(1), "1 handover is not sent to COH Excel.");
  assert.equal(cohUnsentText(3), "3 handovers are not sent to COH Excel.");
  assert.equal(cohUnsentText(0), "");
});

test("Fix 814: the petty cash screen uses these rules", () => {
  const petty = read("src/components/petty-cash.tsx");
  assert.match(petty, /cohPending=\{\(r\) => cohUnsent\(r, cohOn\)\}/); assert.match(petty, /cohUnsentText\(/); assert.match(petty, /data-petty-coh-result/);
});

test("Fix 815: the phone's main amount keeps its + − × ÷ = row after the box loses focus, so the next tap is not moved", () => {
  const calc = read("src/components/calculator-amount.tsx");
  assert.match(calc, /numeric && \(focused \|\| large\) && <div className="mt-1 flex gap-1" data-calc-signs="">/);
  assert.match(read("src/components/petty-cash.tsx"), /<CalculatorAmount large preview numeric label="Amount"/, "the phone entry form's amount is the large one");
});
