// Fix 271: the connection to the customer's e-invoicing provider (main PC). A fake provider answers with the shapes the provider's own
// documents and a real sandbox answer show. The key must never leave the main PC: not in a status, not in an error, not as plain text in the file.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createEInvoiceProvider, forgetProviderKey, keyProblem, PROVIDERS, providerHttpError, refusalReasons } from "./einvoice-provider.mjs";

const KEY = "ak_3466secretkeyvalue9f27e";

function box(company = "co1") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-einv-"));
  const calls = [];
  let answer = () => ({ status: 200, body: {} });
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const a = answer(String(url), init);
    if (a instanceof Error) throw a;
    return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => a.body };
  };
  let current = company;
  const api = createEInvoiceProvider({ root: () => root, companyId: () => current, fetchImpl });
  return { api, root, calls, setAnswer: (f) => { answer = f; }, switchTo: (id) => { current = id; }, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const main = { mainWindow: true };
const everyText = (value) => JSON.stringify(value);

test("nothing is saved at first; a window other than the main PC cannot change the settings", () => {
  const b = box();
  try {
    const s = b.api.status();
    assert.equal(s.keySaved, false);
    assert.equal(s.ready, false);
    assert.equal(s.environment, "SANDBOX");
    assert.equal(s.provider, "aigentrix");
    assert.throws(() => b.api.configure({ apiKey: KEY }, { mainWindow: false }), /on the main PC/);
    assert.throws(() => b.api.configure({ apiKey: KEY }), /on the main PC/);
  } finally { b.cleanup(); }
});

test("the key is kept encrypted on the main PC and never comes back: status, file text and errors", async () => {
  const b = box();
  try {
    const saved = b.api.configure({ provider: "aigentrix", environment: "SANDBOX", providerCompanyId: "12", apiKey: KEY }, main);
    assert.equal(saved.keySaved, true);
    assert.equal(saved.keyHint, "...f27e");
    assert.equal(saved.providerCompanyId, "12");
    assert.equal(everyText(saved).includes(KEY), false, "status never carries the key");
    const file = fs.readFileSync(path.join(b.root, "books", "einvoice-provider.json"), "utf8");
    assert.equal(file.includes(KEY), false, "the key is not in the file as text");
    assert.match(file, /"key":"aes:/);
    assert.equal(fs.existsSync(path.join(b.root, "books", ".einvoice-provider-key")), true);
    // an error text never carries it either
    b.setAnswer(() => ({ status: 401, body: { errorKey: "Invalid API key" } }));
    const bad = await b.api.test();
    assert.equal(bad.ok, false);
    assert.equal(everyText(bad).includes(KEY), false);
    assert.match(bad.error, /did not accept the API key/);
    // keeps the key when a later save leaves it out
    const again = b.api.configure({ environment: "SANDBOX", providerCompanyId: "13" }, main);
    assert.equal(again.keySaved, true);
    assert.equal(again.providerCompanyId, "13");
    const removed = b.api.configure({ removeKey: true }, main);
    assert.equal(removed.keySaved, false);
    assert.equal(removed.ready, false);
  } finally { b.cleanup(); }
});

test("settings are checked: key shape, Live needs a confirm, company id is a number, provider from the list", () => {
  const b = box();
  try {
    assert.match(keyProblem(""), /Paste/);
    assert.match(keyProblem("short"), /does not look like/);
    assert.match(keyProblem("has space in it long enough"), /does not look like/);
    assert.equal(keyProblem(KEY), "");
    assert.throws(() => b.api.configure({ apiKey: "bad key" }, main), /does not look like/);
    assert.throws(() => b.api.configure({ environment: "LIVE" }, main), /Confirm Live/);
    assert.equal(b.api.configure({ environment: "LIVE", confirmLive: true }, main).environment, "LIVE");
    assert.throws(() => b.api.configure({ environment: "MOON" }, main), /Sandbox/);
    assert.throws(() => b.api.configure({ providerCompanyId: "abc" }, main), /a number/);
    assert.throws(() => b.api.configure({ provider: "nobody" }, main), /from the list/);
  } finally { b.cleanup(); }
});

test("each company has its own provider settings and key", () => {
  const b = box("co1");
  try {
    b.api.configure({ apiKey: KEY, providerCompanyId: "1" }, main);
    b.switchTo("co2");
    assert.equal(b.api.status().keySaved, false, "the other company has no key");
    b.api.configure({ apiKey: "ak_other_company_key_77", providerCompanyId: "2" }, main);
    assert.equal(b.api.status().keyHint, "...y_77");
    b.switchTo("co1");
    assert.equal(b.api.status().keyHint, "...f27e");
  } finally { b.cleanup(); }
});

test("sending: the request carries the key header, XML body and the documented query; the real sandbox answer is read", async () => {
  const b = box();
  try {
    b.api.configure({ apiKey: KEY, providerCompanyId: "12" }, main);
    // the answer of a real validate-only call: accepted and saved as a draft, nothing submitted
    b.setAnswer(() => ({ status: 200, body: { documentId: "SAMPLE-INV-0002", invoiceTypeCode: "380", xsdValid: true, xsdErrors: [], schematronValid: true, schematronErrors: [], schematronErrorDetails: [], valid: true, saved: true, entryId: 67212, entryStatus: "DRAFT", submitRequested: false, submitTriggered: false } }));
    const checked = await b.api.submitXml("<Invoice/>", { submit: false });
    assert.deepEqual(checked, { ok: true, environment: "SANDBOX", entryId: "67212", entryStatus: "DRAFT", documentId: "SAMPLE-INV-0002", transmissionId: "", submitted: false });
    const c = b.calls[0];
    assert.equal(c.init.method, "POST");
    assert.equal(c.init.headers["X-API-KEY"], KEY);
    assert.equal(c.init.headers["Content-Type"], "application/xml");
    assert.equal(c.init.body, "<Invoice/>");
    assert.equal(c.init.redirect, "error");
    const u = new URL(c.url);
    assert.equal(u.origin + u.pathname, "https://app.aigentrix.ai/external/api/v1/eInvoiceEntry/peppol/create-from-xml");
    assert.equal(u.searchParams.get("submit"), "false");
    assert.equal(u.searchParams.get("saveOnValidationFailure"), "false");
    assert.equal(u.searchParams.get("environment"), "SANDBOX");
    assert.equal(u.searchParams.get("companyId"), "12");
    // a real send
    b.setAnswer(() => ({ status: 200, body: { valid: true, saved: true, entryId: 67300, entryStatus: "SUBMITTED", submitRequested: true, submitTriggered: true, documentId: "INV-9", transmissionId: "tx-1" } }));
    const sent = await b.api.submitXml("<Invoice/>", { submit: true });
    assert.equal(sent.ok, true);
    assert.equal(sent.submitted, true);
    assert.equal(sent.entryId, "67300");
    assert.equal(new URL(b.calls[1].url).searchParams.get("submit"), "true");
    // the other answer shape seen in a provider note (id / status, no valid flag) is read too
    b.setAnswer(() => ({ status: 200, body: { id: 5042, documentId: "INV-2026-0001", status: "SUBMITTED", xsdValid: true, schematronValid: true } }));
    const alt = await b.api.submitXml("<Invoice/>", { submit: true });
    assert.equal(alt.ok, true);
    assert.equal(alt.entryId, "5042");
    assert.equal(alt.entryStatus, "SUBMITTED");
    assert.equal(alt.submitted, true);
    // an unknown answer is never taken as accepted
    b.setAnswer(() => ({ status: 200, body: { hello: "world" } }));
    assert.equal((await b.api.submitXml("<Invoice/>", { submit: true })).ok, false);
    // saved but not started (for example the company is not registered on Peppol)
    b.setAnswer(() => ({ status: 200, body: { valid: true, saved: true, entryId: 67301, entryStatus: "DRAFT", submitRequested: true, submitTriggered: false } }));
    assert.equal((await b.api.submitXml("<Invoice/>", { submit: true })).submitted, false);
  } finally { b.cleanup(); }
});

test("a file the provider refuses comes back with its reasons and is never treated as sent", async () => {
  const b = box();
  try {
    b.api.configure({ apiKey: KEY }, main);
    b.setAnswer(() => ({ status: 200, body: { success: false, errors: [{ rule: "ibr-134-ae", message: "Seller VAT identifier missing" }] } }));
    const r = await b.api.submitXml("<Invoice/>", { submit: true });
    assert.equal(r.ok, false);
    assert.equal(r.refused, true);
    assert.deepEqual(r.reasons, ["ibr-134-ae: Seller VAT identifier missing"]);
    b.setAnswer(() => ({ status: 200, body: { valid: false, xsdValid: true, schematronValid: false, schematronErrors: ["ibr-185-ae"], schematronErrorDetails: [{ id: "ibr-185-ae", text: "Service accounting code missing" }] } }));
    const r2 = await b.api.submitXml("<Invoice/>", { submit: false });
    assert.equal(r2.ok, false);
    assert.ok(r2.reasons.includes("ibr-185-ae"));
    assert.ok(r2.reasons.includes("ibr-185-ae: Service accounting code missing"));
    assert.deepEqual(refusalReasons({ errors: ["a", "a", { message: "b" }] }), ["a", "b"]);
  } finally { b.cleanup(); }
});

test("failures are answered in plain words and never carry the key", async () => {
  const b = box();
  try {
    await assert.rejects(() => b.api.submitXml("<Invoice/>", { submit: true }), /No API key is saved for this company/);
    b.api.configure({ apiKey: KEY }, main);
    assert.match((await b.api.submitXml("", {})).error, /no e-invoice file/);
    const cases = [[401, /did not accept the API key/], [403, /refused this request/], [404, /did not find/], [429, /too many requests/], [500, /not working right now/]];
    for (const [status, re] of cases) {
      b.setAnswer(() => ({ status, body: { errorKey: "x" } }));
      const r = await b.api.submitXml("<Invoice/>", { submit: true });
      assert.equal(r.ok, false);
      assert.match(r.error, re);
      assert.equal(everyText(r).includes(KEY), false);
    }
    b.setAnswer(() => new Error(`connect ECONNREFUSED while sending ${KEY}`));
    const net = await b.api.submitXml("<Invoice/>", { submit: true });
    assert.match(net.error, /broke while sending.*may have received/, "a real send that breaks says the provider may have it");
    assert.equal(everyText(net).includes(KEY), false, "the network error text is not passed on");
    const checkOnly = await b.api.submitXml("<Invoice/>", { submit: false });
    assert.match(checkOnly.error, /Could not reach the provider/, "a check that breaks is simply not reached");
    assert.match(providerHttpError(400, { errorKey: "Bad entry" }), /Bad entry/);
  } finally { b.cleanup(); }
});

test("status of an entry and the key test read the provider and change nothing", async () => {
  const b = box();
  try {
    b.api.configure({ apiKey: KEY }, main);
    b.setAnswer(() => ({ status: 200, body: { id: 67300, status: "DELIVERED", taxStatus: "REPORTING_CONFIRMED", environment: "SANDBOX" } }));
    const s = await b.api.entryStatus("67300");
    assert.deepEqual(s, { ok: true, entryId: "67300", status: "DELIVERED", taxStatus: "REPORTING_CONFIRMED", environment: "SANDBOX" });
    assert.equal(b.calls[0].init.method, "GET");
    assert.equal(new URL(b.calls[0].url).pathname, "/external/api/v1/eInvoiceEntry/67300");
    assert.equal(b.calls[0].init.body, null);
    assert.match((await b.api.entryStatus("abc")).error, /no provider entry/);
    b.setAnswer(() => ({ status: 200, body: { content: [{ id: 1 }, { id: 2 }] } }));
    const t = await b.api.test();
    assert.equal(t.ok, true);
    assert.equal(t.companies, 2);
    assert.equal(b.calls[b.calls.length - 1].init.method, "GET");
  } finally { b.cleanup(); }
});

test("deleting a company removes its saved provider key, and only that company's", () => {
  const b = box("co1");
  try {
    b.api.configure({ apiKey: KEY }, main);
    b.switchTo("co2");
    b.api.configure({ apiKey: "ak_other_company_key_77" }, main);
    assert.equal(forgetProviderKey(b.root, "co1"), true);
    assert.equal(forgetProviderKey(b.root, "co1"), false, "already gone");
    assert.equal(b.api.status().keySaved, true, "the other company keeps its key");
    b.switchTo("co1");
    assert.equal(b.api.status().keySaved, false);
    assert.equal(forgetProviderKey(path.join(b.root, "nowhere"), "x"), false, "no file, no error");
  } finally { b.cleanup(); }
});

test("Fix 272: a number the provider already holds is reported as such, with its status (the real answer of 2026-11-10)", async () => {
  const b = box();
  try {
    b.api.configure({ apiKey: KEY, providerCompanyId: "4321" }, main);
    b.setAnswer(() => ({ status: 200, body: { createdAt: "2026-01-01T00:00:00.0000000000Z", documentId: "SBX-INV-0001", invoiceTypeCode: "380", sbdhGenerated: false, overwrite: false, existingEntryStatus: "ACKNOWLEDGED", parseSuccess: false, parseError: "Entry already exists with status ACKNOWLEDGED. Submission blocked - only DRAFT, VALIDATION_FAILED, REJECTED, or TRANSMISSION_FAILED entries may be overwritten.", duplicateDocumentId: true, valid: false, saved: false, summary: "Validation failed - document 'SBX-INV-0001' already exists with status ACKNOWLEDGED", submitRequested: true, submitTriggered: false, userId: 1247, companyId: 1374, organisationId: 1171 } }));
    const r = await b.api.submitXml("<Invoice/>", { submit: true });
    assert.equal(r.ok, false);
    assert.equal(r.duplicate, true);
    assert.equal(r.existingStatus, "ACKNOWLEDGED");
    assert.match(r.error, /already has a document with this number \(status ACKNOWLEDGED\). It was not sent again/);
    assert.equal(new URL(b.calls[0].url).searchParams.get("companyId"), "4321");
  } finally { b.cleanup(); }
});

test("Fix 272: when a file is refused and no rule is named, the provider's own words are passed on", async () => {
  const b = box();
  try {
    b.api.configure({ apiKey: KEY }, main);
    b.setAnswer(() => ({ status: 200, body: { valid: false, saved: false, parseSuccess: false, parseError: "The seller is not registered for e-invoicing.", summary: "Validation failed - seller not registered" } }));
    const r = await b.api.submitXml("<Invoice/>", { submit: true });
    assert.equal(r.ok, false);
    assert.deepEqual(r.reasons, ["The seller is not registered for e-invoicing.", "Validation failed - seller not registered"]);
    // a rule list wins over the free text
    b.setAnswer(() => ({ status: 200, body: { valid: false, errors: [{ rule: "ibr-1", message: "x" }], parseError: "ignored" } }));
    assert.deepEqual((await b.api.submitXml("<Invoice/>", { submit: true })).reasons, ["ibr-1: x"]);
  } finally { b.cleanup(); }
});

test("Fix 272: an entry is found by its document number with the documented list call", async () => {
  const b = box();
  try {
    b.api.configure({ apiKey: KEY, providerCompanyId: "4321" }, main);
    b.setAnswer(() => ({ status: 200, body: { content: [{ id: 67001, documentId: "SBX-INV-0010", status: "DELIVERED" }, { id: 67300, documentId: "SBX-INV-0001", status: "ACKNOWLEDGED", taxStatus: "NOT_INITIATED" }], totalElements: 2 } }));
    const f = await b.api.findEntry("SBX-INV-0001", { from: "2026-11-01", to: "2026-11-11" });
    assert.deepEqual(f, { ok: true, entryId: "67300", status: "ACKNOWLEDGED", taxStatus: "NOT_INITIATED" });
    const c = b.calls[0];
    assert.equal(c.init.method, "GET");
    const u = new URL(c.url);
    assert.equal(u.pathname, "/external/api/v1/eInvoiceEntry");
    assert.equal(u.searchParams.get("searchString"), "SBX-INV-0001");
    assert.equal(u.searchParams.get("startDate"), "2026-11-01");
    assert.equal(u.searchParams.get("endDate"), "2026-11-11");
    assert.equal(u.searchParams.get("companyId"), "4321");
    assert.equal(u.searchParams.get("type"), "OUTBOUND");
    assert.equal(c.init.headers["X-API-KEY"], KEY);
    // a different number in the list is never taken
    b.setAnswer(() => ({ status: 200, body: { content: [{ id: 5, documentId: "OTHER-1", status: "DRAFT" }] } }));
    const none = await b.api.findEntry("SBX-INV-0001");
    assert.equal(none.ok, false);
    assert.equal(none.notFound, true);
    assert.match((await b.api.findEntry("")).error, /no number/);
    b.setAnswer(() => ({ status: 401, body: {} }));
    assert.match((await b.api.findEntry("X")).error, /did not accept the API key/);
  } finally { b.cleanup(); }
});

test("AZDAN: accepted response lost, restart finds the original key and UUID without a second POST", async () => {
  const b = box();
  try {
    b.api.configure({ provider: "azdan", environment: "SANDBOX", apiKey: KEY }, main);
    const xml = '<Invoice xmlns:cbc="urn:cbc" xmlns:cac="urn:cac"><cbc:ID>FZ-INV/2026/0050</cbc:ID><cbc:UUID>550e8400-e29b-41d4-a716-446655440000</cbc:UUID><cac:AccountingSupplierParty><cbc:EndpointID schemeID="0235">1234567890</cbc:EndpointID></cac:AccountingSupplierParty><cac:AccountingCustomerParty><cbc:EndpointID schemeID="0235">0987654321</cbc:EndpointID></cac:AccountingCustomerParty></Invoice>';
    const saved = { number: "FZ-INV/2026/0050", xml, uuid: "550e8400-e29b-41d4-a716-446655440000", key: b.api.prepareSubmission(xml).key, provider: "azdan", env: "SANDBOX" };
    let providerDocuments = 0;
    let journalPostings = 1; // invoice was posted before e-invoice submission
    b.setAnswer((url, init) => {
      if (init.method === "POST") { providerDocuments++; return new Error("connection closed after provider accepted"); }
      return { status: 503, body: { error: { code: "QUERY_TIMEOUT" } } };
    });
    const interrupted = await b.api.submitXml(saved.xml, { submit: true, key: saved.key });
    assert.equal(interrupted.ok, false);
    assert.equal(providerDocuments, 1);
    const restarted = createEInvoiceProvider({ root: () => b.root, companyId: () => "co1", fetchImpl: async (url, init) => {
      assert.equal(init.method, "GET");
      assert.equal(new URL(url).pathname.endsWith(`/transactions/by-idempotency/${saved.key}`), true);
      return { ok: true, status: 200, json: async () => ({ transactionId: "az-tx-0050", status: "delivered", idempotencyKey: saved.key }) };
    } });
    const found = await restarted.findEntry(saved.number, { xml: saved.xml, key: saved.key });
    assert.deepEqual(found, { ok: true, entryId: "az-tx-0050", status: "DELIVERED", taxStatus: "" });
    assert.equal(saved.uuid, "550e8400-e29b-41d4-a716-446655440000");
    assert.equal(providerDocuments, 1);
    assert.equal(journalPostings, 1);
    assert.equal(b.api.prepareSubmission(`${xml} `).key === saved.key, false, "changed XML cannot use the old retry key");
    assert.equal((await restarted.findEntry(saved.number, { xml: `${xml} `, key: saved.key })).ok, false);
  } finally { b.cleanup(); }
});

test("AZDAN: 404 permits an exact same-key retry; a failed lookup stays uncertain", async () => {
  const b = box();
  try {
    b.api.configure({ provider: "azdan", apiKey: KEY }, main);
    const xml = '<Invoice><cbc:UUID>same</cbc:UUID></Invoice>';
    const key = b.api.prepareSubmission(xml).key;
    b.setAnswer(() => ({ status: 503, body: { error: { code: "QUERY_TIMEOUT" } } }));
    assert.match((await b.api.findEntry("INV-1", { xml, key })).error, /could not confirm/);
    b.setAnswer(() => ({ status: 404, body: { error: { code: "NOT_FOUND" } } }));
    assert.equal((await b.api.findEntry("INV-1", { xml, key })).notFound, true);
    b.setAnswer(() => ({ status: 200, body: { status: "queued" } }));
    assert.match((await b.api.findEntry("INV-1", { xml, key })).error, /could not confirm/, "a malformed 200 cannot authorize a retry");
    assert.equal(b.calls.some((c) => new URL(c.url).searchParams.get("search") === "INV-1"), false);
  } finally { b.cleanup(); }
});

test("AZDAN: retry key is the same on a repeated send and idempotent answer identifies one transaction", async () => {
  const b = box();
  try {
    b.api.configure({ provider: "azdan", apiKey: KEY }, main);
    const xml = '<Invoice><cbc:UUID>fixed-uuid</cbc:UUID><cac:AccountingSupplierParty><cbc:EndpointID schemeID="0235">1234567890</cbc:EndpointID></cac:AccountingSupplierParty><cac:AccountingCustomerParty><cbc:EndpointID schemeID="0235">0987654321</cbc:EndpointID></cac:AccountingCustomerParty></Invoice>';
    const key = b.api.prepareSubmission(xml).key;
    b.setAnswer(() => ({ status: 202, body: { transactionId: "az-tx-1", status: "queued", idempotent: true } }));
    const r = await b.api.submitXml(xml, { submit: true, key });
    assert.equal(r.duplicate, true);
    assert.equal(r.entryId, "az-tx-1");
    assert.equal(b.calls[0].init.headers["Idempotency-Key"], key);
    await assert.rejects(() => b.api.submitXml(`${xml} `, { submit: true, key }), /retry key does not match/);
    assert.equal(b.calls.length, 1, "mismatched XML is refused locally");
  } finally { b.cleanup(); }
});

test("the privacy page names every provider the program can connect to, with its address", () => {
  const read = (file) => fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
  const page = read("PRIVACY.md").split("## E-invoicing connections")[1].split("\n## ")[0];
  for (const { label, base } of Object.values(PROVIDERS)) {
    assert.ok(page.includes(label), label);
    assert.ok(page.includes(`\`${new URL(base).host}\``), base);
  }
  const portal = [...read("desktop/gst-einvoice.mjs").matchAll(/https:\/\/([a-z.]+)/g)].map((m) => m[1]);
  assert.ok(portal.length >= 2);
  for (const host of portal) assert.ok(page.includes(`\`${host}\``), host);
  assert.match(read("FREE-EDITION.md"), /PRIVACY\.md#e-invoicing-connections/);
});
