// Fix 829: customer Fax on the real books server (real bundle). The form sends Fax; a save that does not send it keeps the saved fax.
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
async function call(pathname, body, headers = trusted) {
  if (body && body.userId) headers = { ...headers, ...(await windowSessionHeaders(body.userId, booksRoot)) };
  const res = captureRes();
  await handleBooksRequest(jsonReq(body, headers), res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
}
let bundleDir = "";
async function buildBundle() {
  if (bundleDir) return bundleDir;
  const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix829-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId });
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json.value; };

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix829-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    await booksQuery(`insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-admin','user-admin','admin','Admin','ADMIN','{}',true,'plain$x')`);
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const faxOf = async (id) => (await booksQuery("select fax from customers where id = $1", [id]))[0]?.fax ?? null;

test("Fix 829: customer Fax is saved, kept when a save does not send it, and cleared only when emptied", async () => {
  await withBooks(async () => {
    const id = ok(await run("masters.saveCustomer", { name: "Al Noor Trading", phone1: "06 742 1100", fax: " 06 742 1101 " })).id;
    assert.equal(await faxOf(id), "06 742 1101", "new customer keeps the typed fax");
    const listed = ok(await run("masters.listCustomers", { q: "" }, "user-admin", "GET"));
    assert.equal(listed.find((c) => c.id === id)?.fax, "06 742 1101", "the list gives the fax to the edit form");

    ok(await run("masters.saveCustomer", { id, name: "Al Noor Trading LLC", phone1: "06 742 1100" }));
    assert.equal(await faxOf(id), "06 742 1101", "a save without Fax keeps it (old code cleared it)");

    ok(await run("masters.saveCustomer", { id, name: "Al Noor Trading LLC", fax: "06 742 1199" }));
    assert.equal(await faxOf(id), "06 742 1199", "a changed fax is saved");

    ok(await run("masters.saveCustomer", { id, name: "Al Noor Trading LLC", fax: "" }));
    assert.equal(await faxOf(id), null, "an emptied Fax box clears it");
  });
});

test("Fix 829: the customer form has a Fax box that is loaded on Edit and sent on Save", () => {
  const src = fs.readFileSync(path.join(repo, "src/routes/_authed/customers.tsx"), "utf8");
  assert.match(src, /<Field label="Fax"><Input type="tel" value=\{form\.fax\}/);
  assert.match(src, /fax: c\.fax \|\| ""/);
  assert.match(src, /phone2: "", fax: "", email: ""/);
});
