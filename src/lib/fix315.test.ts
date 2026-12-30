/** Fix 315: audit L4 (India note GST change is told), L5 (Viewer / Accountant defaults), filed-period check on receipts, payments, journals. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { noteVatNotice } from "./note-vat.ts";
import { defaultsForRole, hasPerm } from "./permissions.ts";

const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("L4: a changed GST figure is reported, an equal one is not", () => {
  assert.equal(noteVatNotice(18, 18, "credit note"), "");
  assert.equal(noteVatNotice(undefined, 9, "credit note"), "");
  assert.match(noteVatNotice(18, 13.5, "credit note"), /saved as 13\.50.*showed 18\.00/);
  const s = src("src/lib/server/sales.ts");
  assert.match(s, /noteVatNotice\(data\.vatAmount, vatAmount, "credit note"\)/);
  assert.match(s, /return \{ id, creditNoteNo, \.\.\.\(vatNotice \? \{ vatNotice \} : \{\}\) \}/);
  assert.match(src("src/lib/server/purchases.ts"), /noteVatNotice\(data\.vatAmount, vatAmount, "debit note"\)/);
  assert.match(src("src/routes/_authed/credit-notes/new.tsx"), /value\.vatNotice/);
});

test("L5: new Viewer has no staff list, new Accountant cannot change Settings", () => {
  const viewer = defaultsForRole("VIEWER");
  assert.equal(viewer.users?.view, false);
  assert.equal(viewer.invoices?.view, true);
  const acc = defaultsForRole("ACCOUNTANT");
  assert.equal(acc.settings?.view, true);
  assert.equal(acc.settings?.edit, false);
  assert.equal(hasPerm("{}", "settings", "edit", "ACCOUNTANT"), false);
  assert.equal(hasPerm("{}", "users", "view", "VIEWER"), false);
  assert.equal(defaultsForRole("ADMIN").settings?.edit, true);
});

test("filed-period check: receipts, payments, journals ask the Hi-Sec PIN; inner saves pass it on", () => {
  assert.match(src("src/lib/server/sales.ts"), /column: "receipt_date", id: editId \}, pin: .*what: "receipt"/);
  assert.match(src("src/lib/server/purchases.ts"), /column: "payment_date", id: editId \}, pin: .*what: "payment"/);
  assert.match(src("src/lib/server/ledger.ts"), /column: "voucher_date", id: editId \}, pin: .*what: "journal"/);
  // Both cheque and Paid now attach the PIN to the nested save after preparing the voucher.
  assert.match(src("src/lib/server/sales.ts"), /saveReceipt\(\{\s*data: \{\s*\.\.\.receipt,\s*description: [^\n]+,\s*filedPeriodPin: data\.filedPeriodPin,\s*\[INVOICE_RECEIPT\]: true,\s*\},?\s*\}\)/);
  assert.match(src("src/lib/server/purchases.ts"), /saveVendorPayment\(\{\s*data: \{\s*\.\.\.payment,\s*description: [^\n]+,\s*filedPeriodPin: data\.filedPeriodPin,\s*\.\.\.\(ownPayment \? \{ \[BILL_PAYMENT\]: true \} : \{\}\),\s*\},?\s*\}\)/);
  assert.match(src("src/lib/server/expense-entry.ts"), /filedPeriodPin: \(data as/);
});
