// Fix 630: one accredited provider for sending and receiving (MoF guidelines V2.1, 6.1); the credit note reason codes (BTAE-03).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { oneProviderWarning } from "./einvoice-provider.ts";
import { CREDIT_REASONS, cleanCreditReason } from "./tax/packs/ae/einvoice-data.ts";

test("one provider: a warning only when sending and receiving use different provider companies", () => {
  assert.equal(oneProviderWarning("azdan", "azdan"), "");
  assert.equal(oneProviderWarning("azdan", "azdan_dev"), "", "the two AZDAN servers are AZDAN");
  assert.equal(oneProviderWarning("wafeq_live", "wafeq"), "");
  assert.equal(oneProviderWarning("azdan", ""), "", "receiving off");
  assert.match(oneProviderWarning("aigentrix", "azdan"), /Aigentrix.*AZDAN.*only one accredited provider/);
  assert.match(oneProviderWarning("azdan", "wafeq_live"), /AZDAN.*Wafeq/);
});

test("credit reasons: the six official codes; anything else is not a code", () => {
  assert.deepEqual(CREDIT_REASONS.map((r) => r.code), ["DL8.61.1.A", "DL8.61.1.B", "DL8.61.1.C", "DL8.61.1.D", "DL8.61.1.E", "VD"]);
  assert.equal(cleanCreditReason("dl8.61.1.c"), "DL8.61.1.C");
  assert.equal(cleanCreditReason("DL8.61.1.F"), "");
});

test("wiring: the chosen code wins in the file; the picker is on the credit note panel; the warning is in Settings", () => {
  assert.match(readFileSync(new URL("./tax/packs/ae/pint-ae-sql.ts", import.meta.url), "utf8"), /cleanCreditReason\(head\.einvoice_reason_code\) \|\| creditReasonCode\(head\.reason\)/);
  assert.match(readFileSync(new URL("../components/einvoice-button.tsx", import.meta.url), "utf8"), /kind === "credit-note" \? <CreditReasonPicker id=\{id\} \/>/);
  assert.match(readFileSync(new URL("../components/einvoice-provider-rows.tsx", import.meta.url), "utf8"), /oneProviderWarning\(cfg\.provider, receiveProvider\)/);
  assert.match(readFileSync(new URL("../routes/_authed/settings.tsx", import.meta.url), "utf8"), /<EInvoiceProviderRows receiveProvider=/);
  const manifest = readFileSync(new URL("../../desktop/server-fns-manifest.mjs", import.meta.url), "utf8");
  assert.match(manifest, /"ae-einvoice\.creditReasonState"/);
  assert.match(manifest, /"ae-einvoice\.saveCreditReason"/);
});
