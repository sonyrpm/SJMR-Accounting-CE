// Fix 628 (AZDAN audit 2026-12-07): the retry key names the mode, so a Live send never reuses the key of a Sandbox test of the same
// file; an AZDAN answer of the other mode is never taken as this send; the AZDAN test server is always Sandbox; each AZDAN server keeps
// its own sender; a key without read permission is named in Test connection; a file without a size is not read whole into memory.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test from "node:test";
import { createEInvoiceProvider } from "./einvoice-provider.mjs";

const main = { mainWindow: true };
const xml = `<Invoice><cbc:UUID>u-628</cbc:UUID><cac:AccountingSupplierParty><cbc:EndpointID schemeID="0235">1000000001</cbc:EndpointID></cac:AccountingSupplierParty><cac:AccountingCustomerParty><cbc:EndpointID schemeID="0235">1000000002</cbc:EndpointID></cac:AccountingCustomerParty></Invoice>`;
const legacyKey = `sjmr-u-628-${crypto.createHash("sha256").update(xml).digest("hex").slice(0, 12)}`;

function provider(answer) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix628-"));
  const sent = [];
  const api = createEInvoiceProvider({
    root: () => root, companyId: () => "c1",
    fetchImpl: async (url, o = {}) => {
      const req = { url, method: o.method || "GET", body: o.body ? JSON.parse(o.body) : null, key: o.headers?.["Idempotency-Key"] };
      sent.push(req);
      return answer(req, sent);
    },
  });
  return { api, sent, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("the retry key names the mode: a Live send of a file tested in Sandbox gets a new key", async () => {
  const p = provider(() => Response.json({ transactionId: "t1", status: "queued", environment: "test" }, { status: 202 }));
  try {
    p.api.configure({ provider: "azdan", environment: "SANDBOX", apiKey: "fixture-key-azdan" }, main);
    const test1 = p.api.prepareSubmission(xml);
    p.api.configure({ provider: "azdan", environment: "LIVE", confirmLive: true }, main);
    const live = p.api.prepareSubmission(xml);
    assert.match(test1.key, /^sjmr-test-u-628-/);
    assert.match(live.key, /^sjmr-prod-u-628-/);
    assert.notEqual(test1.key, live.key);
    assert.equal(live.legacyKey, legacyKey, "the older key form is still recognised");
  } finally { p.done(); }
});

test("a request saved before Fix 628 is retried with its own older key", async () => {
  const p = provider(() => Response.json({ transactionId: "t1", status: "queued", environment: "production" }, { status: 202 }));
  try {
    p.api.configure({ provider: "azdan", environment: "LIVE", confirmLive: true, apiKey: "fixture-key-azdan" }, main);
    const r = await p.api.submitXml(xml, { submit: true, key: legacyKey, expectedProvider: "azdan", expectedEnvironment: "LIVE" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(p.sent[0].key, legacyKey, "the saved key is sent, not a new one");
    await assert.rejects(p.api.submitXml(xml, { submit: true, key: "sjmr-other-key", expectedProvider: "azdan", expectedEnvironment: "LIVE" }), /does not match/);
  } finally { p.done(); }
});

test("an idempotent answer of the other mode is not taken as this send", async () => {
  const p = provider(() => Response.json({ transactionId: "t_test", status: "delivered", idempotent: true, environment: "test" }, { status: 202 }));
  try {
    p.api.configure({ provider: "azdan", environment: "LIVE", confirmLive: true, apiKey: "fixture-key-azdan" }, main);
    const r = await p.api.submitXml(xml, { submit: true, expectedProvider: "azdan", expectedEnvironment: "LIVE" });
    assert.equal(r.ok, false);
    assert.notEqual(r.duplicate, true, "not saved as 'already sent'");
    assert.match(r.error, /test mode/);
  } finally { p.done(); }
});

test("a 409 duplicate whose earlier transaction is of the other mode is refused, not taken over", async () => {
  const p = provider((req) => req.method === "GET"
    ? Response.json({ transaction: { transactionId: "t_old", environment: "test", status: "delivered" } })
    : Response.json({ error: { code: "DUPLICATE_DOCUMENT", details: [{ existingTransactionId: "t_old", existingStatus: "delivered" }] } }, { status: 409 }));
  try {
    p.api.configure({ provider: "azdan", environment: "LIVE", confirmLive: true, apiKey: "fixture-key-azdan" }, main);
    const r = await p.api.submitXml(xml, { submit: true, expectedProvider: "azdan", expectedEnvironment: "LIVE" });
    assert.equal(r.ok, false);
    assert.notEqual(r.duplicate, true);
    assert.equal(r.definitive, true);
    assert.match(r.error, /test mode/);
    assert.match(p.sent[1].url, /\/transactions\/t_old$/);
  } finally { p.done(); }
});

test("a 409 duplicate of the same mode is still taken over (Fix 468)", async () => {
  const p = provider((req) => req.method === "GET"
    ? Response.json({ transaction: { transactionId: "t_old", environment: "production", status: "delivered" } })
    : Response.json({ error: { code: "DUPLICATE_DOCUMENT", details: [{ existingTransactionId: "t_old", existingStatus: "delivered" }] } }, { status: 409 }));
  try {
    p.api.configure({ provider: "azdan", environment: "LIVE", confirmLive: true, apiKey: "fixture-key-azdan" }, main);
    const r = await p.api.submitXml(xml, { submit: true, expectedProvider: "azdan", expectedEnvironment: "LIVE" });
    assert.equal(r.duplicate, true);
    assert.equal(r.entryId, "t_old");
  } finally { p.done(); }
});

test("the AZDAN test server is always Sandbox, and each AZDAN server keeps its own sender", () => {
  const p = provider(() => Response.json({}));
  try {
    p.api.configure({ provider: "azdan", environment: "LIVE", confirmLive: true, senderPeppolId: "0235:1000000001", apiKey: "fixture-key-azdan" }, main);
    const dev = p.api.configure({ provider: "azdan_dev", senderPeppolId: "0235:1001112107", apiKey: "fixture-key-dev" }, main);
    assert.equal(dev.environment, "SANDBOX", "Live saved before does not carry over to the test server");
    const back = p.api.configure({ provider: "azdan" }, main);
    assert.equal(back.senderPeppolId, "0235:1000000001", "the production sender comes back");
    assert.equal(back.environment, "LIVE");
    assert.deepEqual(back.azdanSenders, { azdan: "0235:1000000001", azdan_dev: "0235:1001112107" });
    const again = p.api.configure({ provider: "azdan_dev" }, main);
    assert.equal(again.senderPeppolId, "0235:1001112107");
    assert.equal(again.environment, "SANDBOX");
  } finally { p.done(); }
});

test("Test connection names the missing read permission", async () => {
  const p = provider(() => Response.json({ error: { code: "FORBIDDEN" } }, { status: 403 }));
  try {
    p.api.configure({ provider: "azdan", environment: "SANDBOX", apiKey: "fixture-key-azdan" }, main);
    const r = await p.api.test();
    assert.equal(r.ok, false);
    assert.match(r.error, /Read documents and their status/);
  } finally { p.done(); }
});

test("a file without a size is stopped at the limit while it is read", async () => {
  let pulled = 0;
  const big = new ReadableStream({
    pull(c) { pulled++; if (pulled > 20) { c.close(); return; } c.enqueue(new Uint8Array(1_000_000)); },
  });
  const p = provider(() => new Response(big, { status: 200 }));
  try {
    p.api.configure({ provider: "azdan", environment: "SANDBOX", apiKey: "fixture-key-azdan" }, main);
    const r = await p.api.downloadFile("txn_1234", "invoice-xml");
    assert.equal(r.ok, false);
    assert.match(r.error, /too large/);
    assert.ok(pulled <= 7, `stopped early (${pulled} pieces read)`);
  } finally { p.done(); }
});
