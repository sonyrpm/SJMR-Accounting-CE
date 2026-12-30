import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isFinalStatus } from "./einvoice-provider.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("only a delivered document stops the automatic status reading", () => {
  for (const s of ["DELIVERED", "ACKNOWLEDGED"]) assert.equal(isFinalStatus(s), true, s);
  for (const s of ["", "DRAFT", "SUBMITTED", "PROCESSING", "VALIDATION_PASSED", "SENDING", "REJECTED", "SJMR_SENDING"]) assert.equal(isFinalStatus(s), false, s);
});

test("wiring: the repeated 'Sent.' wording is gone, the manual mark is hidden while a provider is connected, the status is read again by itself", () => {
  const actions = read("src/lib/server/ae-einvoice.ts");
  assert.doesNotMatch(actions, /`Sent\. \$\{statusWords\(status\)\}\.`/);
  assert.match(actions, /message: \(submitted \? "The provider accepted the e-invoice\." : message\) \+ notes/);
  assert.match(actions, /"The status was read from the provider\."/, "Fix 278: the message also says when the document was locked");
  const sent = read("src/components/einvoice-button.tsx");
  assert.match(sent, /providerStatus\(\)\.then\(\(p\) => setConnected\(p\.ready === true && !p\.filePlan\)\)\.catch\(\(\) => setConnected\(false\)\)/);
  assert.match(sent, /\{!state && step === "" && maySend \? \(/, "Fix 278: the manual mark button is back, also for a connected provider");
  assert.match(sent, /\{state && step === "" && mayUnlock \? \(\s+<Button type="button" variant="secondary" className="order-1" onClick=\{\(\) => \{ setErr\(""\); setStep\("unlock"\); \}\}>Unlock/, "a locked document can still be unlocked");
  const box = read("src/components/einvoice-provider-box.tsx");
  assert.match(box, /\[8000, 40000\]\.map\(\(ms\)/);
  assert.match(box, /if \(!now \|\| providerApproved\(now\)\) return;/);
  assert.match(box, /timers\.current\.forEach\(\(t\) => window\.clearTimeout\(t\)\)/);
});

test("wiring: one E-invoice panel on the invoice, the saved credit note page and right after a credit note is issued", () => {
  const button = read("src/components/einvoice-button.tsx");
  assert.match(button, /export function EInvoicePanel/);
  assert.match(button, /<h2 className="font-semibold">E-invoice<\/h2>/);
  for (const part of ["EInvoiceProviderBox", "EInvoiceSentBox", "EInvoicePintlint"]) assert.match(button, new RegExp(`<${part} kind=\\{kind\\} id=\\{id\\} />`), part);
  assert.match(read("src/routes/_authed/credit-notes/$id.tsx"), /\{!editing \? <EInvoicePanel kind="credit-note" id=\{d\.id\} \/> : null\}/);
  assert.match(read("src/routes/_authed/credit-notes/new.tsx"), /\{saved \? <EInvoicePanel kind="credit-note" id=\{saved\.id\} \/> : null\}/, "send options right after saving");
  const invoice = read("src/components/invoice-form.tsx");
  assert.equal((invoice.match(/<EInvoicePanel /g) || []).length, 1);
  assert.doesNotMatch(invoice, /<EInvoice(SentBox|Pintlint|ProviderBox)/);
  // the buttons of the three parts sit in one row, their messages under it
  for (const f of ["einvoice-button.tsx", "einvoice-provider-box.tsx"]) assert.match(read("src/components/" + f), /className="order-2 w-full/, f);
});
