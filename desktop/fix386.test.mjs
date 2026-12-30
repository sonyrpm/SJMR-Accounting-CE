import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createBooksSync, handleSyncRoute, normalizeAddress, pairingCode } from "./books-sync.mjs";

function tempRoot(name) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), `sjmr-sync-${name}-`)); fs.mkdirSync(path.join(dir, "books")); return dir; }
const sendJson = (res, status, body) => { res.statusCode = status; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(body)); return true; };
const readBody = (req) => new Promise((resolve, reject) => { const c = []; req.on("data", (x) => c.push(x)); req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(c).toString("utf8") || "{}")); } catch (e) { reject(e); } }); });

async function setup() {
  const sourceRoot = tempRoot("a"), targetRoot = tempRoot("b");
  const company = JSON.stringify({ app: "sjmr-accounting", tables: { customers: [{ id: "c1", name: "Alpha" }] } });
  const source = createBooksSync({ root: () => sourceRoot, installId: () => "source-install-00000000", computerName: () => "ACCOUNTS" });
  const target = createBooksSync({ root: () => targetRoot, installId: () => "laptop-install-00000000-aaaa", computerName: () => "LAPTOP" });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const handled = await handleSyncRoute(req, res, url, req.method, { sync: source, readBody, callerIp: req.socket.remoteAddress, sendJson, exportFile: async () => company });
    if (!handled) sendJson(res, 404, { ok: false });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const address = `127.0.0.1:${server.address().port}`;
  return { source, target, server, address, company, close: () => new Promise((r) => server.close(r)) };
}

test("Fix 386: the source refuses everything until sharing is switched on", async () => {
  const t = await setup();
  try {
    await assert.rejects(() => t.target.target.pairStart(t.address), /does not allow other PCs/);
    t.source.source.setEnabled(true);
    const info = await t.target.target.pairStart(t.address);
    assert.equal(info.waiting, true);
    t.source.source.setEnabled(false);
    await assert.rejects(() => t.target.target.pairCheck(), /does not allow other PCs/);
  } finally { await t.close(); }
});

test("Fix 386: approval shows the PC and a code both sides can compare, then the export arrives decrypted and only for that PC", async () => {
  const t = await setup();
  try {
    t.source.source.setEnabled(true);
    const asked = await t.target.target.pairStart(t.address);
    const waiting = t.source.source.pending();
    assert.equal(waiting.length, 1);
    assert.equal(waiting[0].name, "LAPTOP");
    assert.equal(waiting[0].installId, "laptop-install-00000000-aaaa");
    assert.equal(waiting[0].code, asked.code, "the same six digits on both screens");
    assert.equal((await t.target.target.pairCheck()).state, "pending");
    t.source.source.approve("laptop-install-00000000-aaaa");
    assert.equal((await t.target.target.pairCheck()).state, "paired");
    assert.equal(await t.target.target.fetchExport(), t.company, "the laptop gets the company text");
    assert.equal(t.source.source.settings().peers[0].name, "LAPTOP");
    assert.ok(t.source.source.settings().peers[0].lastPull);
  } finally { await t.close(); }
});

test("Fix 386: another PC with a copied installation id cannot pull, a removed PC must pair again", async () => {
  const t = await setup();
  try {
    t.source.source.setEnabled(true);
    await t.target.target.pairStart(t.address);
    t.source.source.approve("laptop-install-00000000-aaaa");
    await t.target.target.pairCheck();
    // a stranger who knows only the installation id
    const stranger = createBooksSync({ root: () => tempRoot("c"), installId: () => "laptop-install-00000000-aaaa", computerName: () => "EVIL" });
    await assert.rejects(() => stranger.target.pairStart(t.address), /already approved/);
    // forged export request: right id, wrong key
    const { httpRequest } = await import("./books-sync.mjs");
    await assert.rejects(() => httpRequest(`http://${t.address}`, "/__desktop/sync/export", { installId: "laptop-install-00000000-aaaa", ts: Date.now(), nonce: "a".repeat(32), mac: "b".repeat(64) }, { binary: true }), /Not allowed/);
    // the real laptop still works, and removal ends it
    assert.equal(await t.target.target.fetchExport(), t.company);
    t.source.source.remove("laptop-install-00000000-aaaa");
    await assert.rejects(() => t.target.target.fetchExport(), /not approved/);
    assert.equal(t.target.target.info().paired, false, "the laptop forgot the old key");
  } finally { await t.close(); }
});

test("Fix 386: a rejected request ends the pairing; the pairing code needs both keys; addresses are checked", async () => {
  const t = await setup();
  try {
    t.source.source.setEnabled(true);
    await t.target.target.pairStart(t.address);
    t.source.source.reject("laptop-install-00000000-aaaa");
    assert.equal((await t.target.target.pairCheck()).state, "rejected");
    assert.equal(t.target.target.info().waiting, false);
  } finally { await t.close(); }
  assert.match(pairingCode("AAAA", "BBBB"), /^\d{6}$/);
  assert.equal(pairingCode("AAAA", "BBBB"), pairingCode("BBBB", "AAAA"));
  assert.equal(normalizeAddress("192.168.1.20"), "http://192.168.1.20:18765");
  assert.equal(normalizeAddress("http://pc.local:19000/"), "http://pc.local:19000");
  assert.throws(() => normalizeAddress("http://user:pw@host"), /user name/);
  assert.throws(() => normalizeAddress(""), /Enter the address/);
});
