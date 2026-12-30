/**
 * Fix 470c: the e-invoice VAT question is asked once across the filed-period Hi-Sec PIN resend.
 * The confirmation token must stay valid until the save actually proceeds; changed figures still re-ask.
 * The no-TRN (B2C) skip is unchanged.
 */
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  consumeEinvoiceSaveConfirm,
  einvoiceSaveCheckOn,
  einvoiceSaveGate,
  figuresFingerprint,
  resetEinvoiceSaveAsks,
  type SaveFigures,
} from "./server/einvoice-save-check.ts";
import { invoiceVatLines } from "./tax/packs/ae/pint-ae-sql.ts";
import { einvoiceVatAsk } from "./einvoice-save-warning.ts";
import { einvoiceAppliesTo } from "./einvoice-b2c.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

afterEach(() => resetEinvoiceSaveAsks());

const tenLines = Array.from({ length: 10 }, () => ({
  itemId: "it1", quantity: 1, unitPrice: 10.1, discount: 0, ratePct: 5, vatAmount: 0.51, amount: 10.1,
}));
function figures(over: Partial<SaveFigures> = {}): SaveFigures {
  return { kind: "invoice", documentId: "", lines: tenLines, headerDiscount: 0, roundOff: null, totals: { subtotal: 101, vat: 5.1, total: 106.1 }, ...over };
}
const vatLinesOf = (f: SaveFigures) => invoiceVatLines(f.lines.map((l) => ({ amount: l.amount, vat: l.vatAmount, ratePct: l.ratePct })), f.headerDiscount, "STANDARD");

async function refusal(fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (err) {
    const ask = einvoiceVatAsk(err);
    assert.ok(ask, String(err));
    return ask;
  }
  assert.fail("expected the Save warning");
}

test("Fix 470c: after the VAT confirmation, a filed-period (Hi-Sec) refusal does not ask the VAT question again", async () => {
  const f = figures();
  const ask = await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: {} }));
  const data = { einvoiceVatConfirm: { token: ask.token, fingerprint: ask.fingerprint } };
  const first = await einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data });
  assert.ok(first.confirmed, "the VAT question was confirmed");
  // The invoice save then hits guardFiledPeriod and throws; nothing is written, so the token must not have been consumed.
  // The window resends the same save with filedPeriodPin and the same einvoiceVatConfirm (local-fn keeps both on `data`).
  const second = await einvoiceSaveGate({
    applies: true,
    userId: "u1",
    figures: f,
    vatLines: vatLinesOf(f),
    data: { ...data, filedPeriodPin: "1234" },
  });
  assert.ok(second.confirmed, "the same confirmation is accepted on the PIN resend");
  assert.equal(second.confirmed.token, ask.token);
  assert.equal(second.confirmed.fingerprint, ask.fingerprint);
  // The save now proceeds (audit row written); the token is used once.
  consumeEinvoiceSaveConfirm(second);
  await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data }));
});

test("Fix 470c: changed figures after the VAT confirmation are asked again; the fingerprint still binds", async () => {
  const f = figures();
  const ask = await refusal(() => einvoiceSaveGate({ applies: true, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: {} }));
  const changed = { ...f, headerDiscount: 0.1 };
  const again = await refusal(() =>
    einvoiceSaveGate({
      applies: true,
      userId: "u1",
      figures: changed,
      vatLines: vatLinesOf(changed),
      data: { einvoiceVatConfirm: { token: ask.token, fingerprint: ask.fingerprint } },
    }),
  );
  assert.notEqual(again.token, ask.token);
  assert.notEqual(again.fingerprint, ask.fingerprint);
  assert.equal(again.fingerprint, await figuresFingerprint(changed));
});

test("Fix 470c: the invoice asks VAT before the filed-period PIN, and the token is consumed only when the audit is written", () => {
  const sales = read("src/lib/server/sales.ts");
  const inv = sales.slice(sales.indexOf("export const saveInvoice"), sales.indexOf("export const deleteInvoice"));
  const gate = inv.indexOf("await einvoiceSaveGate(");
  const startTx = inv.indexOf("return withDocSave(");
  const filed = inv.indexOf("await guardFiledPeriod(");
  const audit = inv.indexOf("await auditEinvoiceSavedInvalid(");
  assert.ok(gate > 0 && gate < startTx, "invoice: VAT check is before the save transaction");
  assert.ok(filed > startTx && audit > filed, "invoice: the confirmation is audited after the filed-period PIN check");
  const check = read("src/lib/server/einvoice-save-check.ts");
  assert.match(check, /consumeEinvoiceSaveConfirm\(pass\)/);
  assert.match(check, /a valid confirmation is kept until the save proceeds/i);
  const ui = read("src/lib/local-fn.ts");
  const pin = ui.indexOf("filedPeriodPin: pin");
  const confirm = ui.indexOf("einvoiceVatConfirm:");
  assert.ok(pin > 0 && confirm > pin, "the window adds the PIN to the same data that already holds the VAT confirmation");
  // no-TRN customers still skip the warning (the panel's B2C rule); that behaviour is not part of this fix
  assert.match(check, /return einvoiceAppliesTo\(row\?\.trn, row\?\.buyer_type\)/ /* Fix 629 */);
  assert.equal(einvoiceAppliesTo(""), false);
  assert.equal(einvoiceAppliesTo("100000000000003"), true);
});

test("Fix 470c: einvoiceSaveCheckOn still skips a customer with no TRN (unchanged)", async () => {
  // The gate itself never reads the TRN; applicability stays einvoiceAppliesTo (Fix 279 / 470b).
  assert.equal(einvoiceAppliesTo(""), false);
  assert.equal(einvoiceAppliesTo(null), false);
  const f = figures();
  const pass = await einvoiceSaveGate({ applies: false, userId: "u1", figures: f, vatLines: vatLinesOf(f), data: {} });
  assert.deepEqual(pass, { confirmed: null });
  assert.equal(typeof einvoiceSaveCheckOn, "function");
});
