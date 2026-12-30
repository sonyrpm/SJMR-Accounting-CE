// Fix 367: Verify GSTIN through the real books server, the real action bundle and a fake WhiteBooks host (harness copied from the Fix 362 test).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, rememberLicense } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");
const HOST_TOKEN = "host-token-test";
const trusted = { "x-sjmr-host-token": HOST_TOKEN };

const captureRes = () => ({ statusCode: 0, body: "", setHeader() {}, end(text) { this.body = String(text || ""); } });
function jsonReq(body, headers = {}, ip = "127.0.0.1", method = "POST") {
  return { method, headers, socket: { remoteAddress: ip }, on(event, fn) { if (event === "data" && method === "POST") fn(Buffer.from(JSON.stringify(body))); if (event === "end") fn(); } };
}
let booksRoot = "";
async function call(pathname, body, headers = trusted, ip = "127.0.0.1", method = "POST") {
  if (headers && headers["x-sjmr-host-token"] && !headers["x-sjmr-net-session"] && !headers["x-sjmr-superadmin-session"] && body && body.userId && ip === "127.0.0.1") {
    headers = { ...headers, ...(await windowSessionHeaders(body.userId, booksRoot)) };
  }
  const res = captureRes();
  await handleBooksRequest(jsonReq(body, headers, ip, method), res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
}
let bundleDir = "";
async function buildBundle() {
  if (bundleDir) return bundleDir;
  const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix367-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
function booksSql() {
  const sql = async () => [];
  sql.query = (text, params = []) => booksQuery(text, params || []);
  sql.lanBooks = true;
  return sql;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix367-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    const limited = JSON.stringify({ invoices: { view: true, add: true }, purchases: { view: true, add: true }, receipts: { view: true }, vendorPayments: { view: true } });
    for (const [id, user, name, role, perms] of [
      ["s-admin", "admin", "Admin", "ADMIN", "{}"],
      ["s-acc", "limited", "Limited", "ACCOUNTANT", limited],
      ["s-view", "viewer", "Viewer", "VIEWER", "{}"],
    ]) {
      await booksQuery(
        `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$4,$5,$6,true,$7)`,
        [id, `user-${user}`, user, name, role, perms, "plain$x"],
      );
    }
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C-1', 'Alpha Trading')");
    await booksQuery("insert into inventory_categories (id, name) values ('cat1', 'Goods') on conflict do nothing").catch(() => {});
    await booksQuery("insert into suppliers (id, supplier_code, name) values ('s1', 'S-1', 'Beta Supplies')");
    await booksQuery("update settings set tax_regime='IN', country_code='IN', currency='INR', state_code='27', vat_trn='27AAPFU0939F1ZV', legal_name='Seller Co', city='Bengaluru', pincode='560001', address='1 Test Road' where id='company'");
    const auth = await import("../src/lib/ensure-auth.ts");
    const { packSeed } = await import("../src/lib/tax/seed.ts");
    await auth.seedCoa(booksSql(), packSeed("IN").chart);
    await auth.replaceSeededTaxRates(booksSql(), packSeed("IN"));
    await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(booksSql());
    await auth.applyNewCompanyDefaults(booksSql());
    await booksQuery("update settings set tax_regime='IN', country_code='IN', currency='INR', state_code='27', vat_trn='27AAPFU0939F1ZV', gst_einvoice_applicable=true, vat_rate=18 where id='company'");
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}



const FAKE = { calls: [] };
const realFetch = globalThis.fetch;
const RECORD = { Gstin: "29AAACH7409R1ZX", TradeName: "Acme Traders", LegalName: "Acme Traders Private Limited", AddrBno: "12", AddrSt: "MG Road", AddrLoc: "Bengaluru", StateCode: 29, AddrPncd: 560001, TxpType: "REG", Status: "ACT", BlkStatus: "U" };
function installFake(mode = "ok") {
  FAKE.calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if (!u.startsWith("https://apisandbox.whitebooks.in")) return realFetch(url, init);
    FAKE.calls.push({ url: u, headers: init.headers });
    const json = (status, body) => ({ status, text: async () => JSON.stringify(body) });
    if (u.includes("/einvoice/authenticate")) return json(200, { status_cd: "1", data: { AuthToken: "tok-1" } });
    if (u.includes("/type/GSTNDETAILS/")) {
      if (mode === "unknown") return json(200, { status_cd: "0", error: { error_cd: "3028", message: "GSTIN is not available in the master database" } });
      if (mode === "cancelled") return json(200, { status_cd: "1", data: { ...RECORD, Status: "CNL", DtDReg: "2025-03-01" } });
      return json(200, { status_cd: "1", data: RECORD });
    }
    return json(404, { status_cd: "0" });
  };
}
const SECRETS = ["cid-secret-id-1234", "csecret-value-5678", "Pw-secret-9"];
const config = { environment: "SANDBOX", email: "me@example.com", username: "BVMGSP", ipAddress: "203.0.113.10", sandboxGstin: "29AAGCB1286Q000", clientId: SECRETS[0], clientSecret: SECRETS[1], password: SECRETS[2] };

test("Fix 367: Verify GSTIN asks the portal, shows the record and refuses an invalid or unknown GSTIN in plain words", async () => {
  await withBooks(async () => {
    try {
      installFake("ok");
      // portal not set up yet
      const early = await run("gst-einvoice.verifyGstin", { gstin: "29AAACH7409R1ZX", party: "customer" }, "user-admin", "GET");
      assert.equal(early.json.value.ok, false);
      assert.match(early.json.value.error, /not complete/);
      assert.equal((await run("gst-einvoice.saveGstPortalConfig", config)).json.ok, true);
      const ok = (await run("gst-einvoice.verifyGstin", { gstin: "29aaach7409r1zx", party: "customer" }, "user-admin", "GET")).json;
      assert.equal(ok.ok, true, JSON.stringify(ok));
      assert.equal(ok.value.ok, true, JSON.stringify(ok.value));
      assert.equal(ok.value.active, true);
      assert.equal(ok.value.legalName, "Acme Traders Private Limited");
      assert.equal(ok.value.pin, "560001");
      assert.match(ok.value.verdict, /Active/);
      assert.equal(ok.value.sandbox, true);
      const call = FAKE.calls.find((c) => c.url.includes("GSTNDETAILS"));
      assert.ok(call.url.includes("param1=29AAACH7409R1ZX"));
      assert.equal(call.headers.gstin, "29AAGCB1286Q000", "the sandbox test seller GSTIN is used");
      for (const s of SECRETS) assert.ok(!JSON.stringify(ok).includes(s));
      // a badly formed GSTIN never reaches the portal
      FAKE.calls = [];
      const bad = (await run("gst-einvoice.verifyGstin", { gstin: "29AAACH7409R1ZY", party: "vendor" }, "user-admin", "GET")).json.value;
      assert.equal(bad.ok, false);
      assert.match(bad.error, /not valid/);
      assert.equal(FAKE.calls.length, 0);
      // a GSTIN the portal does not know / has cancelled
      installFake("unknown");
      const unknown = (await run("gst-einvoice.verifyGstin", { gstin: "29AAACH7409R1ZX", party: "customer" }, "user-admin", "GET")).json.value;
      assert.equal(unknown.ok, false);
      assert.match(unknown.error, /not available|3028/);
      installFake("cancelled");
      const cnl = (await run("gst-einvoice.verifyGstin", { gstin: "29AAACH7409R1ZX", party: "customer" }, "user-admin", "GET")).json.value;
      assert.equal(cnl.active, false);
      assert.match(cnl.verdict, /Not active/);
      // a viewer may not use it; with the switch off it is refused
      assert.equal((await run("gst-einvoice.verifyGstin", { gstin: "29AAACH7409R1ZX", party: "customer" }, "user-viewer", "GET")).json.ok, false);
      await booksQuery("update settings set gst_einvoice_applicable = false where id = 'company'");
      assert.equal((await run("gst-einvoice.verifyGstin", { gstin: "29AAACH7409R1ZX", party: "customer" }, "user-admin", "GET")).json.ok, false);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

test("Fix 367: the customer and vendor forms carry the button, only for the India portal", () => {
  const src = (f) => fs.readFileSync(path.join(repo, f), "utf8");
  for (const f of ["src/routes/_authed/customers.tsx", "src/routes/_authed/vendors.tsx"]) assert.match(src(f), /<GstinVerify gstin=\{form\.trn\}/);
  assert.match(src("src/components/gstin-verify.tsx"), /gst_einvoice_applicable === true/);
  assert.match(src("src/components/gstin-verify.tsx"), /Fill empty fields/);
});
