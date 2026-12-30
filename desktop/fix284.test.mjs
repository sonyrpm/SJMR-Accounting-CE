// Fix 284: AZDAN as a second e-invoicing provider. A fake AZDAN host answers with the shapes of AZDAN's own developer documents
// (validate 200 / submit 202 / status / errors). The XML is a real file made by SJMR (invoice FZ-INV/2026/0013, which AZDAN's
// own Test API validated in XML mode on 2026-11-11).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { azdanEnvelopeFrom, azdanFailure, azdanStatus, createEInvoiceProvider } from "./einvoice-provider.mjs";

const KEY = "azd_test_AbCdEfSecretValue0123456789abcdefghij";
const XML = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:ID>FZ-INV/2026/0013</cbc:ID>
  <cbc:UUID>d39c27fe-8cc5-54ca-b69b-776769de29a7</cbc:UUID>
  <cac:AccountingSupplierParty><cac:Party><cbc:EndpointID schemeID="0235">1000000000</cbc:EndpointID></cac:Party></cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty><cac:Party><cbc:EndpointID schemeID="0235">1041968874</cbc:EndpointID></cac:Party></cac:AccountingCustomerParty>
</Invoice>`;

function box() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-azdan-"));
  const calls = [];
  let answer = () => ({ status: 200, body: {} });
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const a = answer(String(url), init);
    if (a instanceof Error) throw a;
    return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.body };
  };
  const api = createEInvoiceProvider({ root: () => root, companyId: () => "co1", fetchImpl });
  return { api, root, calls, setAnswer: (f) => { answer = f; }, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const main = { mainWindow: true };

test("the envelope is read from the e-invoice file itself", () => {
  const e = azdanEnvelopeFrom(XML);
  assert.deepEqual(e, { documentType: "invoice", senderPeppolId: "0235:1000000000", receiverPeppolId: "0235:1041968874", uuid: "d39c27fe-8cc5-54ca-b69b-776769de29a7" });
  assert.equal(azdanEnvelopeFrom(XML.replace(/Invoice/g, "CreditNote")).documentType, "creditNote");
  assert.equal(azdanEnvelopeFrom("<x/>").documentType, "");
});

test("AZDAN's status words map to the words SJMR shows", () => {
  assert.equal(azdanStatus("queued"), "SUBMITTED");
  assert.equal(azdanStatus("sending"), "SENDING");
  assert.equal(azdanStatus("delivered"), "DELIVERED");
  assert.equal(azdanStatus("failed"), "FAILED");
  assert.equal(azdanStatus("quarantined"), "QUARANTINED");
  assert.equal(azdanStatus(""), "");
});

test("each provider has its own key; choosing AZDAN does not reuse the Aigentrix key", () => {
  const b = box();
  try {
    b.api.configure({ provider: "aigentrix", apiKey: crypto.randomUUID() }, main);
    const s = b.api.configure({ provider: "azdan" }, main);
    assert.equal(s.provider, "azdan");
    assert.equal(s.keySaved, false, "no AZDAN key yet");
    const t = b.api.configure({ apiKey: KEY, senderPeppolId: "0235:1000000000" }, main);
    assert.equal(t.keySaved, true);
    assert.equal(t.senderPeppolId, "0235:1000000000");
    assert.equal(JSON.stringify(t).includes(KEY), false);
    assert.equal(b.api.configure({ provider: "aigentrix" }, main).keySaved, true, "the Aigentrix key is still there");
    assert.throws(() => b.api.configure({ senderPeppolId: "1000000000" }, main), /looks like 0235/);
    const file = fs.readFileSync(path.join(b.root, "books", "einvoice-provider.json"), "utf8");
    assert.equal(file.includes(KEY), false);
  } finally { b.cleanup(); }
});

test("check = POST /validate with a bearer key and the XML envelope; nothing is sent (no Idempotency-Key)", async () => {
  const b = box();
  try {
    b.api.configure({ provider: "azdan", apiKey: KEY }, main);
    b.setAnswer(() => ({ status: 200, body: { valid: true, warnings: [], phormSkipped: false } }));
    const r = await b.api.submitXml(XML, { submit: false });
    assert.equal(r.ok, true);
    assert.equal(r.submitted, false);
    const c = b.calls[0];
    assert.equal(c.url, "https://peppol.azdanapps.com/api/v1/integrations/peppol/validate");
    assert.equal(c.init.method, "POST");
    assert.equal(c.init.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(c.init.headers["Idempotency-Key"], undefined);
    const sent = JSON.parse(c.init.body);
    assert.equal(sent.inputType, "xml");
    assert.equal(sent.environment, "test");
    assert.equal(sent.documentType, "invoice");
    assert.equal(sent.senderPeppolId, "0235:1000000000");
    assert.equal(sent.receiverPeppolId, "0235:1041968874");
    assert.equal(sent.xml, XML);
  } finally { b.cleanup(); }
});

test("send = POST /invoices with an Idempotency-Key; 202 queued; Live asks for production", async () => {
  const b = box();
  try {
    b.api.configure({ provider: "azdan", apiKey: KEY, environment: "LIVE", confirmLive: true }, main);
    b.setAnswer(() => ({ status: 202, body: { transactionId: "txn_1789562400000_9f3a1c2b", status: "queued", valid: true, idempotent: false, as4MessageId: "f0debc61@peppol" } }));
    const r = await b.api.submitXml(XML, { submit: true });
    assert.equal(r.ok, true);
    assert.equal(r.submitted, true);
    assert.equal(r.entryId, "txn_1789562400000_9f3a1c2b");
    assert.equal(r.entryStatus, "SUBMITTED");
    const c = b.calls[0];
    assert.equal(c.url, "https://peppol.azdanapps.com/api/v1/integrations/peppol/invoices");
    assert.match(c.init.headers["Idempotency-Key"], /^sjmr-prod-d39c27fe-8cc5-54ca-b69b-776769de29a7-[0-9a-f]{12}$/ /* Fix 628: the mode is in the key */);
    assert.equal(JSON.parse(c.init.body).environment, "production");
    // the same file again gives the same key (a retry never sends twice)
    await b.api.submitXml(XML, { submit: true });
    assert.equal(b.calls[1].init.headers["Idempotency-Key"], c.init.headers["Idempotency-Key"]);
  } finally { b.cleanup(); }
});

test("an idempotent answer is the earlier transaction: nothing new was sent", async () => {
  const b = box();
  try {
    b.api.configure({ provider: "azdan", apiKey: KEY }, main);
    b.setAnswer(() => ({ status: 202, body: { transactionId: "txn_old_1", status: "delivered", idempotent: true } }));
    const r = await b.api.submitXml(XML, { submit: true });
    assert.equal(r.ok, false);
    assert.equal(r.duplicate, true);
    assert.equal(r.existingStatus, "DELIVERED");
    assert.equal(r.entryId, "txn_old_1");
  } finally { b.cleanup(); }
});

test("a refused document gives AZDAN's rule ids; known codes and HTTP errors are plain words; the key never appears", async () => {
  const b = box();
  try {
    b.api.configure({ provider: "azdan", apiKey: KEY }, main);
    b.setAnswer(() => ({ status: 400, body: { valid: false, error: { code: "PINT_VALIDATION_FAILED", message: "Document failed Peppol/PINT validation.", details: [{ code: "ibr-190-ae", severity: "error", message: "Standard rated VAT (category S) must use a rate of 5.00." }] } } }));
    const r = await b.api.submitXml(XML, { submit: false });
    assert.equal(r.ok, false);
    assert.equal(r.refused, true);
    assert.deepEqual(r.reasons, ["ibr-190-ae: Standard rated VAT (category S) must use a rate of 5.00."]);
    for (const [status, code, re] of [[400, "SENDER_NOT_OWNED", /not a participant of your AZDAN account/], [400, "BUYER_TAX_IDENTIFIER_REQUIRED", /buyer needs a tax registration/], [401, "", /did not accept the API key/], [403, "", /scope/], [429, "", /too many requests/], [503, "VALIDATOR_UNAVAILABLE", /checker is not available/], [502, "", /not working right now/]]) {
      b.setAnswer(() => ({ status, body: { error: { code, message: "x" } } }));
      const e = await b.api.submitXml(XML, { submit: true });
      assert.equal(e.ok, false);
      assert.match(e.error, re);
      assert.equal(JSON.stringify(e).includes(KEY), false);
    }
    assert.equal(azdanFailure(400, null).error.startsWith("AZDAN did not accept"), true);
  } finally { b.cleanup(); }
});

test("the sender saved in Settings must be the seller in the file; a broken connection while sending says AZDAN may have it", async () => {
  const b = box();
  try {
    b.api.configure({ provider: "azdan", apiKey: KEY, senderPeppolId: "0235:2222222222" }, main);
    const wrong = await b.api.submitXml(XML, { submit: false });
    assert.equal(wrong.ok, false);
    assert.match(wrong.error, /not the seller's Peppol ID/);
    assert.equal(b.calls.length, 0, "nothing left the PC");
    b.api.configure({ senderPeppolId: "" }, main);
    b.setAnswer(() => new Error("socket hang up"));
    const lost = await b.api.submitXml(XML, { submit: true });
    assert.match(lost.error, /may have received the e-invoice/);
    const noIds = await b.api.submitXml("<Invoice><x/></Invoice>", { submit: false });
    assert.match(noIds.error, /Peppol ID/);
  } finally { b.cleanup(); }
});

test("status of a transaction reads AZDAN; delivered also reads the tax authority report; a failure keeps its reason", async () => {
  const b = box();
  try {
    b.api.configure({ provider: "azdan", apiKey: KEY }, main);
    b.setAnswer((url) => (url.endsWith("/tdd") ? { status: 200, body: { status: "reported" } } : { status: 200, body: { transactionId: "txn_1", status: "delivered", environment: "test" } }));
    const r = await b.api.entryStatus("txn_1");
    assert.deepEqual([r.ok, r.status, r.taxStatus], [true, "DELIVERED", "REPORTED"]);
    assert.equal(b.calls[0].url, "https://peppol.azdanapps.com/api/v1/integrations/peppol/transactions/txn_1");
    b.setAnswer(() => ({ status: 200, body: { status: { transaction: "failed", failureReason: "Receiver not registered" } } }));
    const f = await b.api.entryStatus("txn_1");
    assert.deepEqual([f.status, f.message], ["FAILED", "Receiver not registered"]);
    b.setAnswer(() => ({ status: 404, body: { error: { code: "NOT_FOUND" } } }));
    assert.equal((await b.api.entryStatus("txn_1")).ok, false);
    assert.equal((await b.api.entryStatus("a b")).ok, false);
  } finally { b.cleanup(); }
});

test("the connection test reads one transaction (nothing changes); a number is never searched at AZDAN (Fix 486)", async () => {
  const b = box();
  try {
    b.api.configure({ provider: "azdan", apiKey: KEY }, main);
    b.setAnswer(() => ({ status: 200, body: { items: [], pagination: { hasNext: false } } }));
    assert.equal((await b.api.test()).ok, true);
    assert.match(b.calls[0].url, /\/transactions\?limit=1/);
    // Fix 486: AZDAN's search does not look at document numbers, so a number alone is never sent there (no false "not found")
    b.calls.length = 0;
    b.setAnswer(() => ({ status: 200, body: { items: [{ transactionId: "txn_7", status: "sending", invoiceNumber: "FZ-INV/2026/0013" }] } }));
    const f = await b.api.findEntry("FZ-INV/2026/0013");
    assert.equal(f.ok, false);
    assert.notEqual(f.notFound, true);
    assert.equal(b.calls.length, 0, "nothing asked by number");
  } finally { b.cleanup(); }
});

test("wiring: provider choice, sender field, one-provider rule, statuses", () => {
  const read = (p) => fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "..", p), "utf8");
  const rows = read("src/components/einvoice-provider-rows.tsx");
  assert.match(rows, /<option value="azdan">AZDAN<\/option>/);
  assert.match(rows, /Sender Peppol ID/);
  const server = read("src/lib/server/ae-einvoice.ts");
  assert.match(server, /otherProviderHolds\(before, cfg\.provider\)/);
  assert.match(server, /Choose that provider in Settings/);
  const lib = read("src/lib/einvoice-provider.ts");
  assert.match(lib, /FAILED: "Delivery failed"/);
  assert.match(lib, /"TRANSMISSION_FAILED", "FAILED"/);
});
