// Fix 279: a consumer sale (customer without a TRN, B2C) is not e-invoiced: the panel gets a plain note. Real books server, real bundle.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix279-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix279-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    const limited = JSON.stringify({ inventory: { view: true } });
    for (const [id, user, name, role, perms] of [
      ["s-admin", "admin", "Admin", "ADMIN", "{}"],
      ["s-acc", "limited", "Limited", "ACCOUNTANT", limited],
    ]) {
      await booksQuery(
        `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$4,$5,$6,true,$7)`,
        [id, `user-${user}`, user, name, role, perms, "plain$x"],
      );
    }
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}





import { b2cNotice, isB2c } from "../src/lib/einvoice-b2c.ts";

async function seed() {
  await booksQuery("update settings set einvoice_enabled = true where id = 'company'");
  await booksQuery("insert into customers (id, customer_code, name, trn) values ('c-b2b','C-1','Alpha Trading','100123456700003'),('c-b2c','C-2','Walk-in Buyer',''),('c-null','C-3','No TRN Co',null),('c-bad','C-4','Typo Co','12AB')");
  for (const [id, no, cust] of [["i-b2b", "INV-1", "c-b2b"], ["i-b2c", "INV-2", "c-b2c"], ["i-null", "INV-3", "c-null"], ["i-bad", "INV-4", "c-bad"]]) {
    await booksQuery("insert into invoices (id, invoice_no, customer_id, total_amount) values ($1,$2,$3,105)", [id, no, cust]);
  }
  await booksQuery("insert into credit_notes (id, credit_note_no, customer_id, amount) values ('cn-b2c','CN/1','c-b2c',10),('cn-b2b','CN/2','c-b2b',10)");
}
const applies = (kind, id, user = "user-admin") => run("ae-einvoice.einvoiceApplies", { kind, id }, user, "GET");

test("pure rule: only an empty TRN is B2C; the note names the customer and says nothing is sent", () => {
  assert.equal(isB2c(""), true);
  assert.equal(isB2c("   "), true);
  assert.equal(isB2c(null), true);
  assert.equal(isB2c(undefined), true);
  assert.equal(isB2c("100123456700003"), false);
  assert.equal(isB2c("12AB"), false, "a TRN that is typed but wrong is a problem of the document, not B2C");
  assert.match(b2cNotice("Walk-in Buyer", "invoice"), /Walk-in Buyer has no TRN.*consumer sale \(B2C\).*outside e-invoicing.*set "Customer type \(e-invoicing\)" to Business/ /* Fix 629 */);
  assert.match(b2cNotice("", "credit-note"), /^Not e-invoiced: This customer has no TRN/);
  assert.match(b2cNotice("X", "credit-note"), /ordinary credit note/);
});

test("real books: invoices and credit notes of a customer without a TRN are 'not e-invoiced'; a customer with a TRN (even a wrong one) is not", async () => {
  await withBooks(async () => {
    await seed();
    const b2b = await applies("invoice", "i-b2b");
    assert.equal(b2b.json.ok, true, JSON.stringify(b2b.json));
    assert.deepEqual(b2b.json.value, { applies: true, notice: "" });
    for (const id of ["i-b2c", "i-null"]) {
      const r = await applies("invoice", id);
      assert.equal(r.json.value.applies, false, id);
      assert.match(r.json.value.notice, /no TRN/);
    }
    assert.equal((await applies("invoice", "i-b2c")).json.value.notice.includes("Walk-in Buyer"), true);
    assert.equal((await applies("invoice", "i-bad")).json.value.applies, true, "a wrong TRN stays a problem the file check reports");
    assert.equal((await applies("credit-note", "cn-b2c")).json.value.applies, false);
    assert.equal((await applies("credit-note", "cn-b2b")).json.value.applies, true);
    assert.equal((await applies("invoice", "missing")).json.value.applies, true, "an unknown document is not called B2C");
  });
});

test("it is refused while e-invoicing is off, for a bad kind, and without view permission", async () => {
  await withBooks(async () => {
    await seed();
    await booksQuery(`update staff_users set permissions = '{"invoices":{"view":false},"creditNotes":{"view":false}}' where user_id = 'user-limited'`);
    const none = await run("ae-einvoice.einvoiceApplies", { kind: "invoice", id: "i-b2c" }, "user-limited", "GET");
    assert.equal(none.json.ok, false, "the limited user cannot view invoices");
    const bad = await applies("order", "i-b2c");
    assert.equal(bad.json.ok, false);
    await booksQuery("update settings set einvoice_enabled = false where id = 'company'");
    const off = await applies("invoice", "i-b2c");
    assert.equal(off.json.ok, false);
    assert.match(JSON.stringify(off.json), /switched off/);
  });
});

test("wiring: the panel shows the note instead of the buttons, the action is a main-PC read, the research is kept", () => {
  const read = (p) => fs.readFileSync(path.join(repo, p), "utf8");
  const panel = read("src/components/einvoice-button.tsx");
  assert.match(panel, /einvoiceApplies\(\{ data: \{ kind, id \} \}\)/);
  assert.match(panel, /if \(!applies\.applies\) \{/);
  assert.match(read("desktop/server-fns-manifest.mjs"), /"ae-einvoice\.einvoiceApplies"/);
});
