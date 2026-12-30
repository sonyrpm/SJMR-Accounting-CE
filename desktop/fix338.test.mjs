import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test, { after } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { initBooks, closeBooks, booksQuery, handleBooksRequest, rememberLicense, recordLogin } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let bundle = "";
after(() => { if (bundle) fs.rmSync(bundle, { recursive: true, force: true }); });

async function withBooks(fn, regime = "") {
  if (!bundle) {
    const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts/build-server-fns.mjs")).href);
    bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix338-bundle-"));
    await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix338-"));
  const previous = { token: process.env.SJMR_HOST_OPEN_TOKEN, bundle: process.env.SJMR_SERVER_FNS_DIR };
  const token = crypto.randomUUID();
  process.env.SJMR_HOST_OPEN_TOKEN = token;
  process.env.SJMR_SERVER_FNS_DIR = bundle;
  try {
    await initBooks(root);
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings(id,company_name) values('company','Synthetic checks') on conflict(id) do nothing");
    if (regime) await booksQuery("update settings set tax_regime=$1,country_code=$1,currency='INR',state_code='27' where id='company'", [regime]);
    await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active) values('staff','check-admin','check-admin','Check','ADMIN','{}',true)");
    const session = recordLogin({ user_id: "check-admin", username: "check-admin", name: "Check", role: "ADMIN" }, "127.0.0.1", "");
    const run = async (name, data, method = "POST") => {
      const body = { name, method, data, userId: "check-admin" };
      const req = { method: "POST", headers: { "x-sjmr-host-token": token, "x-sjmr-net-session": session }, socket: { remoteAddress: "127.0.0.1" }, on(e, f) { if (e === "data") f(Buffer.from(JSON.stringify(body))); if (e === "end") f(); } };
      const res = { statusCode: 0, body: "", setHeader() {}, end(s) { this.body = String(s || ""); } };
      await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/fn"), 18765);
      return JSON.parse(res.body || "{}");
    };
    // Prepare these temporary books through the same action path as the application.
    const ready = await run("delivery.listDeliveryNotes", {}, "GET");
    assert.equal(ready.ok, true, JSON.stringify(ready));
    await fn(run);
  } finally {
    await closeBooks();
    rememberLicense({ state: "none", canPost: false });
    for (const [key, value] of [["SJMR_HOST_OPEN_TOKEN", previous.token], ["SJMR_SERVER_FNS_DIR", previous.bundle]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}


const call = async (run, name, data, method = "POST") => {
  const result = await run(name, data, method);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
};
const quoteData = () => ({
  quotationDate: "2026-11-15", validUntil: "2026-12-15", customerId: "c1", terms: "", salesPerson: "", notes: "", discount: 0,
  items: [{ id: "l1", itemId: null, description: "Pump", extraDesc: "Model A", quantity: 1, unitCode: "NOS", unitPrice: 100, amount: 1, vatAmount: 0 }],
});

async function convertedLine(run, on) {
  await booksQuery("update settings set quotation_reference_on=$1 where id='company'", [on]);
  const saved = await call(run, "quotes.saveQuotation", quoteData());
  const converted = await call(run, "quotes.convertQuotation", { id: saved.id });
  const rows = await booksQuery("select extra_desc from proforma_items where proforma_id=$1 order by sort_order", [converted.id]);
  return String(rows[0].extra_desc || "");
}

test("Fix 338: 'Against quotation' text is added only while the Settings switch is on (default off)", () =>
  withBooks(async (run) => {
    await booksQuery("insert into customers(id,customer_code,name,address) values('c1','C1','Customer','Address')");
    const def = await booksQuery("select quotation_reference_on from settings where id='company'");
    assert.equal(def[0].quotation_reference_on, false);
    assert.equal(await convertedLine(run, false), "Model A");
    const on = await convertedLine(run, true);
    assert.match(on, /^Model A\nAgainst quotation .+ dated 15\/11\/2026$/);
    assert.equal(on.split("Against quotation").length, 2);
  }));
