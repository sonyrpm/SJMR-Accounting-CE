// Fix 285: the AZDAN test server (peppol-dev.azdanapps.com) as its own provider choice: its own address, its own key, Sandbox only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { azdanFailure, createEInvoiceProvider, isAzdan, PROVIDERS } from "./einvoice-provider.mjs";

const KEY = "azd_live_DevServerKey0123456789abcdefghijklmnop";
const XML = `<Invoice xmlns:cac="x" xmlns:cbc="y"><cbc:UUID>u-1</cbc:UUID><cac:AccountingSupplierParty><cac:Party><cbc:EndpointID schemeID="0235">1000000000</cbc:EndpointID></cac:Party></cac:AccountingSupplierParty><cac:AccountingCustomerParty><cac:Party><cbc:EndpointID schemeID="0235">1041968874</cbc:EndpointID></cac:Party></cac:AccountingCustomerParty></Invoice>`;
const main = { mainWindow: true };

function box() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-azdev-"));
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return { ok: true, status: 200, json: async () => ({ valid: true }) };
  };
  const api = createEInvoiceProvider({ root: () => root, companyId: () => "co1", fetchImpl });
  return { api, calls, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("the test server is its own choice with the peppol-dev address and speaks the AZDAN API", async () => {
  assert.equal(PROVIDERS.azdan_dev.base, "https://peppol-dev.azdanapps.com");
  assert.equal(isAzdan("azdan"), true);
  assert.equal(isAzdan("azdan_dev"), true);
  assert.equal(isAzdan("aigentrix"), false);
  const b = box();
  try {
    b.api.configure({ provider: "azdan_dev", apiKey: KEY }, main);
    const r = await b.api.submitXml(XML, { submit: false });
    assert.equal(r.ok, true);
    assert.equal(b.calls[0].url, "https://peppol-dev.azdanapps.com/api/v1/integrations/peppol/validate");
    assert.equal(b.calls[0].init.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(JSON.parse(b.calls[0].init.body).environment, "test");
  } finally { b.cleanup(); }
});

test("keys are separate: the production AZDAN key is not used on the test server and the other way round", async () => {
  const b = box();
  try {
    b.api.configure({ provider: "azdan", apiKey: "azd_live_ProductionKey0123456789abcdefghijklmn" }, main);
    assert.equal(b.api.configure({ provider: "azdan_dev" }, main).keySaved, false);
    b.api.configure({ apiKey: KEY }, main);
    await b.api.submitXml(XML, { submit: false });
    assert.match(b.calls.at(-1).url, /^https:\/\/peppol-dev\./);
    assert.equal(b.api.configure({ provider: "azdan" }, main).keySaved, true);
    await b.api.submitXml(XML, { submit: false });
    assert.match(b.calls.at(-1).url, /^https:\/\/peppol\.azdanapps/);
    assert.equal(b.api.status().providerLabel, "AZDAN");
  } finally { b.cleanup(); }
});

test("the test server has no Live mode", () => {
  const b = box();
  try {
    assert.throws(() => b.api.configure({ provider: "azdan_dev", environment: "LIVE", confirmLive: true, apiKey: KEY }, main), /only has a test network/);
    b.api.configure({ provider: "azdan_dev", environment: "SANDBOX", apiKey: KEY }, main);
    assert.throws(() => b.api.configure({ environment: "LIVE", confirmLive: true }, main), /only has a test network/);
  } finally { b.cleanup(); }
});

test("a VALIDATION error lists the failed fields (issues) with the other details", () => {
  const f = azdanFailure(400, { error: { code: "VALIDATION", message: "Invalid request", issues: [{ path: "payload.supplier.taxId", message: "Required" }], details: [{ code: "ibr-190-ae", message: "Rate must be 5.00" }] } });
  assert.equal(f.reasons.length, 2);
  assert.ok(f.reasons.includes("ibr-190-ae: Rate must be 5.00"));
  assert.ok(f.reasons.some((r) => r.includes("Required")));
});

test("wiring: the settings list offers the test server and the box wording follows both AZDAN servers", () => {
  const read = (p) => fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "..", p), "utf8");
  assert.match(read("src/components/einvoice-provider-rows.tsx"), /value="azdan_dev">AZDAN test server \(peppol-dev\)/);
  assert.match(read("src/components/einvoice-provider-box.tsx"), /sendQuestion\([^\n]+cfg\.provider === "aigentrix"\)/, "both test and production connections to AZDAN use dry-run wording");
  for (const file of ["src/components/einvoice-provider-rows.tsx", "src/routes/_authed/settings.tsx"]) {
    for (const row of read(file).split("\n").filter(line => line.includes("<SettingRow") && line.includes("hint="))) {
      // Skip the connection selector in conditional hints while still checking both branches of the visible copy.
      const copy = row.replace(/\bprovider === "wafeq_live"/g, "");
      assert.doesNotMatch(copy, /AZDAN|Aigentrix|Wafeq/i, "provider names belong in the options");
    }
  }
});
