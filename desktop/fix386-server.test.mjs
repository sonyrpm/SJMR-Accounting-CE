// Fix 386: the source PC side with the real books server: sharing switch, approval through the real actions, and the encrypted export of the real company.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeBooks, booksQuery, handleBooksRequest, handleBooksSyncRoute, initBooks, rememberLicense } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { createBooksSync } from "./books-sync.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");
const HOST_TOKEN = "host-token-test";
const trusted = { "x-sjmr-host-token": HOST_TOKEN };
let booksRoot = "";
const captureRes = () => ({ statusCode: 0, body: "", setHeader() {}, end(text) { this.body = String(text || ""); } });
function jsonReq(body, headers = {}, ip = "127.0.0.1", method = "POST") {
  return { method, headers, socket: { remoteAddress: ip }, on(event, fn) { if (event === "data" && method === "POST") fn(Buffer.from(JSON.stringify(body))); if (event === "end") fn(); } };
}
async function call(pathname, body, headers = trusted) {
  if (body && body.userId) headers = { ...headers, ...(await windowSessionHeaders(body.userId, booksRoot)) };
  const res = captureRes();
  await handleBooksRequest(jsonReq(body, headers), res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId });

test("Fix 386: approval and export on the real books server", async () => {
  const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
  const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix386-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix386-"));
  const targetRoot = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix386-t-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  const licenceDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix386-lic-"));
  fs.writeFileSync(path.join(licenceDir, "install.json"), JSON.stringify({ installId: "11111111-2222-3333-4444-555555555555" }));
  process.env.SJMR_LICENSE_DIR = licenceDir;
  let server;
  try {
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Example Water Test') on conflict (id) do nothing");
    await booksQuery("insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-admin','user-admin','admin','Admin','ADMIN','{}',true,'plain$x')");
    await booksQuery("insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-view','user-viewer','viewer','Viewer','VIEWER','{}',true,'plain$x')");
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C-1', 'Alpha Trading')");

    // a small web server in front of the real route, like run.mjs does
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url, "http://x");
      if (!(await handleBooksSyncRoute(req, res, url, req.method, { callerIp: req.socket.remoteAddress }))) { res.statusCode = 404; res.end("{}"); }
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const address = `127.0.0.1:${server.address().port}`;
    const laptop = createBooksSync({ root: () => targetRoot, installId: () => "laptop-install-00000000-aaaa", computerName: () => "LAPTOP" });

    // sharing is Off by default: the laptop is refused
    await assert.rejects(() => laptop.target.pairStart(address), /does not allow other PCs/);

    // the switch is Developer only and runs on the main PC
    const noRight = await run("books-sync.syncSetEnabled", { on: true }, "user-admin");
    assert.notEqual(noRight.status, 200, "an Administrator cannot switch sharing on");
    const overview = await run("books-sync.syncOverview", undefined, "user-viewer", "GET");
    assert.notEqual(overview.status, 200, "a viewer cannot read the pull settings");
    fs.writeFileSync(path.join(root, "books", "sync-peers.json"), JSON.stringify({ enabled: true, peers: [] })); // what the Developer's switch writes

    await laptop.target.pairStart(address);
    const seen = await run("books-sync.syncPending", undefined, "user-admin", "GET");
    assert.equal(seen.status, 200);
    const list = Array.isArray(seen.json) ? seen.json : (seen.json.value ?? seen.json.result ?? seen.json.data); assert.equal(list?.length, 1, JSON.stringify(seen.json));
    const ok = await run("books-sync.syncApprove", { installId: "laptop-install-00000000-aaaa" }, "user-admin");
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal((await laptop.target.pairCheck()).state, "paired");

    const text = await laptop.target.fetchExport();
    const file = JSON.parse(text);
    assert.equal(file.tables.settings.find((r) => r.id === "company").company_name, "Example Water Test");
    assert.ok(file.tables.customers.some((r) => r.id === "c1"));

    // the export action cannot be called from a window, with or without a guess at the token
    const direct = await run("books-sync.syncExportForPeer", { token: "x" }, "user-admin", "GET");
    assert.notEqual(direct.status, 200, "a window cannot run the export action");
    assert.ok(!/__sjmrSyncToken/.test(JSON.stringify(direct.json)));
    // a removed PC cannot pull again
    const gone = await run("books-sync.syncRemove", { installId: "laptop-install-00000000-aaaa" }, "user-admin");
    assert.equal(gone.status, 200);
    await assert.rejects(() => laptop.target.fetchExport(), /not approved/);
  } finally {
    if (server) await new Promise((r) => server.close(r));
    await closeBooks();
    delete process.env.SJMR_LICENSE_DIR;
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN; else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    for (const dir of [root, targetRoot, licenceDir, bundleDir]) fs.rmSync(dir, { recursive: true, force: true });
  }
});
