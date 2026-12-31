// Fix 468: AZDAN connector after the API documents of 2026-11-24: /api/v1 address, inbound list, file download through a signed link
// (the key never goes to the link), 409 duplicate takes over, 422 reason, reported_to_fta is finished.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { azdanFailure, azdanStatus, createEInvoiceProvider } from "./einvoice-provider.mjs";

const KEY = "azd_test_AbCdEfSecretValue0123456789abcdefghij";
const main = { mainWindow: true };
const XML = `<?xml version="1.0"?><Invoice xmlns:cac="a" xmlns:cbc="b"><cbc:ID>FZ-1</cbc:ID><cbc:UUID>u-468</cbc:UUID><cac:AccountingSupplierParty><cac:Party><cbc:EndpointID schemeID="0235">1000000000</cbc:EndpointID></cac:Party></cac:AccountingSupplierParty><cac:AccountingCustomerParty><cac:Party><cbc:EndpointID schemeID="0235">1098765432</cbc:EndpointID></cac:Party></cac:AccountingCustomerParty></Invoice>`;

function box() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-468-"));
  const calls = [];
  let answer = () => ({ status: 200, body: {} });
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const a = answer(String(url), init);
    if (a instanceof Error) throw a;
    const headers = new Map(Object.entries(a.headers || {}));
    const raw = a.raw !== undefined ? Buffer.from(a.raw) : Buffer.from(JSON.stringify(a.body ?? {}));
    return {
      ok: a.status >= 200 && a.status < 300,
      status: a.status,
      headers: { get: (k) => headers.get(k.toLowerCase()) ?? null },
      json: async () => a.body,
      arrayBuffer: async () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length),
    };
  };
  const api = createEInvoiceProvider({ root: () => root, companyId: () => "co1", fetchImpl });
  api.configure({ provider: "azdan", apiKey: KEY, senderPeppolId: "0235:1000000000" }, main);
  return { api, calls, setAnswer: (f) => { answer = f; }, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("reported_to_fta is a known finished status word", () => {
  assert.equal(azdanStatus("reported_to_fta"), "REPORTED_TO_FTA");
});

test("the inbound list asks for this company's received documents on the v1 address", async () => {
  const b = box();
  try {
    b.setAnswer(() => ({ status: 200, body: { items: [{ transactionId: "txn_in1", status: "delivered", documentType: "invoice", sender: { participantId: "0235:1002345678", name: "Gulf Pumps" }, createdAt: "2026-11-24T08:00:00Z", documents: { invoiceXml: { available: true }, invoicePdf: { available: true } } }], pagination: { hasNext: true, nextCursor: "c2" } } }));
    const r = await b.api.inboxList({ since: "2026-11-01T00:00:00Z" });
    assert.equal(r.ok, true);
    const u = new URL(b.calls[0].url);
    assert.equal(u.pathname, "/api/v1/integrations/peppol/transactions");
    assert.equal(u.searchParams.get("direction"), "inbound");
    assert.equal(u.searchParams.get("receiverPeppolId"), "0235:1000000000");
    assert.equal(u.searchParams.get("environment"), "test");
    assert.ok(u.searchParams.get("dateFrom"));
    assert.equal(r.items[0].transactionId, "txn_in1");
    assert.equal(r.items[0].senderName, "Gulf Pumps");
    assert.equal(r.items[0].xml, true);
    assert.equal(r.nextCursor, "c2");
  } finally { b.cleanup(); }
});

test("a file behind a signed link is downloaded without the key; only HTTPS links are followed", async () => {
  const b = box();
  try {
    b.setAnswer((url) => url.includes("/files/") ? { status: 302, headers: { location: "https://storage.example/signed?sig=abc" } } : { status: 200, raw: "<Invoice/>" });
    const r = await b.api.downloadFile("txn_in1", "invoice-xml");
    assert.equal(r.ok, true);
    assert.equal(r.text, "<Invoice/>");
    assert.equal(b.calls[0].init.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(b.calls[1].url, "https://storage.example/signed?sig=abc");
    assert.equal(b.calls[1].init.headers, undefined, "the key never goes to the storage link");
    b.setAnswer(() => ({ status: 302, headers: { location: "http://storage.example/plain" } }));
    const bad = await b.api.downloadFile("txn_in1", "invoice-xml");
    assert.equal(bad.ok, false);
    assert.match(bad.error, /does not trust/);
    b.setAnswer(() => ({ status: 200, raw: "not a pdf" }));
    assert.match((await b.api.downloadFile("txn_in1", "invoice-pdf", { lang: "ar" })).error, /did not send a PDF/);
    assert.match(b.calls.at(-1).url, /files\/invoice-pdf\?lang=ar$/);
    assert.equal((await b.api.downloadFile("txn_in1", "other")).ok, false);
  } finally { b.cleanup(); }
});

test("409 duplicate takes over the earlier transaction; 422 names the reason; a lost answer is found by the idempotency key", async () => {
  const b = box();
  try {
    b.setAnswer(() => ({ status: 409, body: { error: { code: "DUPLICATE_DOCUMENT", message: "dup", details: [{ existingTransactionId: "txn_old", existingStatus: "delivered" }] } } }));
    const d = await b.api.submitXml(XML, { submit: true });
    assert.equal(d.ok, false);
    assert.equal(d.duplicate, true);
    assert.equal(d.entryId, "txn_old");
    const f = azdanFailure(422, { error: { code: "AP_CORE_REJECTED", message: "x", details: { reason: "RECEIVER_NOT_REGISTERED" } } });
    assert.match(f.error, /Peppol/i);
    let n = 0;
    b.setAnswer((url) => {
      n += 1;
      if (url.endsWith("/invoices")) return new Error("socket hang up");
      if (url.includes("/by-idempotency/")) return { status: 200, body: { transaction: { transactionId: "txn_lost", status: "queued" } } };
      return { status: 200, body: {} };
    });
    const lost = await b.api.submitXml(XML, { submit: true });
    assert.ok(n >= 2);
    assert.ok(b.calls.some((c) => c.url.includes("/transactions/by-idempotency/sjmr-")), "asked by the idempotency key");
    assert.equal(lost.entryId, "txn_lost");
  } finally { b.cleanup(); }
});

test("a saved purchase connection supplies inbox and file requests independently of the sales provider", async () => {
  const b = box();
  try {
    b.api.configure({ provider: "wafeq", environment: "SANDBOX", taxpayerId: "seller", grantId: "grant", apiKey: "pk_test_fixture" }, main);
    const inbox = await b.api.inboxList({ provider: "azdan" });
    assert.equal(inbox.ok, true);
    assert.equal(inbox.provider, "azdan");
    b.setAnswer(() => ({ status: 200, raw: "<Invoice/>" }));
    assert.equal((await b.api.downloadFile("txn_in1", "invoice-xml", { provider: "azdan" })).ok, true);
    for (const {url, init} of b.calls) {
      assert.equal(new URL(url).hostname, "peppol.azdanapps.com");
      assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
    }
    assert.equal(b.api.status().provider, "wafeq");
  } finally { b.cleanup(); }
});
