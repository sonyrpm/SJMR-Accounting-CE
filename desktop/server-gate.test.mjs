import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { booksQuery, closeBooks, initBooks, networkSessionLive, recordLogin } from "./books-server.mjs";
import { hostTokenMatches } from "./pdf-delivery.mjs";
import { handleSuperAdminSecurityHttp, hashSecret, superAdminSessionProof } from "./superadmin-security-store.mjs";
import { clientAddress, headerValue, requestIsLoopback } from "./vpn-proxy.mjs";
import { hasPerm } from "../src/lib/permissions.ts";
import {
  BODY_BACKUP,
  BODY_DEFAULT,
  actionPermitted,
  csrfRefusal,
  hostRefusal,
  bodyLimitFor,
  buildAuthorizer,
  decideDesktopAccess,
  handleBackupRoute,
  readRequestBuffer,
  rejectIfUnsafe,
  sendJson,
  staffRowFromBooks,
} from "./server-gate.mjs";

const TOKEN = "host-token-test";
const SECRET = "proxy-secret-test";
const BOOKS = JSON.stringify({ app: "sjmr-accounting", tables: { settings: [] } });
const ENCRYPTED = JSON.stringify({ app: "sjmr-encrypted-backup", enc: "AES-GCM", salt: "aa", iv: "bb", data: "cc" });

function payload(name, json = BOOKS, extra = {}) {
  return JSON.stringify({ name, json, ...extra });
}

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function ask(port, { method = "GET", path: pathname = "/", headers = {}, body = null } = {}) {
  return new Promise((resolve, _reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: pathname, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json;
        try { json = JSON.parse(text); } catch { json = null; }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on("error", (err) => resolve({ status: 0, json: null, text: String(err && err.code || err) }));
    if (body == null) req.end();
    else req.end(body);
  });
}

test("backup and WhatsApp permissions match the staff permission table", () => {
  const samples = [
    ["{}", "ADMIN"],
    ["{}", "VIEWER"],
    ["{}", "SALES"],
    ["{}", "ACCOUNTANT"],
    [JSON.stringify({ backup: { view: true, add: false, edit: false, delete: false } }), "VIEWER"],
    [JSON.stringify({ settings: { view: true, add: false, edit: true, delete: false } }), "SALES"],
    [JSON.stringify({ whatsapp: { view: true, add: false, edit: false, delete: false } }), "SALES"],
  ];
  for (const [raw, role] of samples) {
    assert.equal(actionPermitted(raw, role, "backup.view"), hasPerm(raw, "backup", "view", role));
    assert.equal(actionPermitted(raw, role, "backup.add"), hasPerm(raw, "backup", "add", role));
    assert.equal(actionPermitted(raw, role, "cloud.list"), hasPerm(raw, "backup", "view", role));
    assert.equal(actionPermitted(raw, role, "whatsapp.send"), hasPerm(raw, "whatsapp", "add", role));
  }
  assert.equal(decideDesktopAccess({ action: "cloud.explode", hostTrusted: true }).ok, false);
  // Phase 9: the host token is not a role.
  assert.equal(decideDesktopAccess({ action: "backup.add", hostTrusted: true }).status, 401);
  assert.equal(decideDesktopAccess({ action: "update.manage", hostTrusted: true }).status, 401);
  assert.equal(decideDesktopAccess({ action: "protect.copy", hostTrusted: true }).ok, true);
  assert.equal(decideDesktopAccess({ action: "protect.copy", hostTrusted: true, sessionPresented: true }).status, 401);
  assert.equal(decideDesktopAccess({ action: "protect.settings", hostTrusted: true }).status, 401);
  assert.equal(decideDesktopAccess({ action: "update.manage", hostTrusted: true, staff: { role: "VIEWER", permissions: "{}" } }).status, 403);
  assert.equal(decideDesktopAccess({ action: "installcount.settings", hostTrusted: true, staff: { role: "SALES", permissions: "{}" } }).status, 403);
  assert.deepEqual(decideDesktopAccess({ action: "update.manage", hostTrusted: true, staff: { role: "ADMIN", permissions: "{}" } }), { ok: true, role: "ADMIN" });
  assert.deepEqual(decideDesktopAccess({ action: "cloud.download", remoteDeveloper: true }), { ok: true, role: "SUPERADMIN" });
  assert.equal(decideDesktopAccess({ action: "cloud.connect", staff: { role: "VIEWER", permissions: "{}" } }).status, 403);
  assert.equal(decideDesktopAccess({ action: "whatsapp.status", staff: { role: "VIEWER", permissions: "{}" } }).ok, true);
  assert.equal(bodyLimitFor("/__desktop/save-backup-file"), BODY_BACKUP);
  assert.equal(bodyLimitFor("/__desktop/import-books"), BODY_BACKUP);
  assert.equal(bodyLimitFor("/__desktop/fn-big"), BODY_BACKUP, "a restore carries a whole backup file");
  assert.notEqual(bodyLimitFor("/__desktop/fn"), BODY_BACKUP);
  assert.equal(bodyLimitFor("/__desktop/sql"), BODY_DEFAULT);
});

test("phone and VPN client posts pass the cross-site check; web sites still do not", () => {
  const post = (headers) => ({ method: "POST", headers });
  // The VPN helper rewrites Host to the books port; the browser keeps its own origin.
  const proxied = { host: "127.0.0.1:18765" };
  const opts = { listenPort: 18765, viaProxy: true };
  assert.equal(csrfRefusal(post({ ...proxied, origin: "http://100.64.0.20:18765" }), opts), null);
  assert.equal(csrfRefusal(post({ ...proxied, origin: "http://127.0.0.1:18766", referer: "http://127.0.0.1:18766/invoices" }), opts), null);
  assert.equal(csrfRefusal(post({ ...proxied, origin: "http://sjmr-host-ab12.tail1234.ts.net:18765" }), opts), null);
  assert.equal(csrfRefusal(post({ ...proxied, origin: "https://evil.example" }), opts)?.status, 403);
  assert.equal(csrfRefusal(post({ ...proxied, origin: "http://100.200.1.1:18765" }), opts)?.status, 403);
  assert.equal(csrfRefusal(post({ ...proxied, origin: "null" }), opts)?.status, 403);
  // Without the VPN helper the old rule stays: same host or this PC's own port only.
  const direct = { listenPort: 18765 };
  assert.equal(csrfRefusal(post({ host: "127.0.0.1:18765", origin: "http://127.0.0.1:18766" }), direct)?.status, 403);
  assert.equal(csrfRefusal(post({ host: "192.168.1.10:18765", origin: "http://192.168.1.10:18765" }), direct), null);
  assert.equal(csrfRefusal(post({ host: "127.0.0.1:18765", origin: "http://100.64.0.20:18765" }), direct)?.status, 403);
});

test("body limits leave room for large company backups", () => {
  assert.ok(BODY_BACKUP >= 300 * 1024 * 1024);
  assert.ok(BODY_DEFAULT >= 25 * 1024 * 1024);
});

test("Fix 103: a Host header that does not name this PC is refused (DNS rebinding), before the cross-site check trusts it", () => {
  const own = { ownNames: ["OFFICE-PC"], extra: ["pc1.office"] };
  const ask = (host, extra = {}) => hostRefusal({ headers: { host } }, { ...own, ...extra });
  for (const ok of ["127.0.0.1:18765", "192.168.1.10:18765", "[::1]:18765", "localhost:18765", "office-pc:18765", "OFFICE-PC.local:18765", "office-pc.lan", "pc1.office:18765", "host-ab12.tail1234.ts.net:18765"]) {
    assert.equal(ask(ok), null, ok);
  }
  for (const bad of ["evil.example:18765", "rebind.evil.example", "office-pc.evil.example.com", "notoffice-pc:18765"]) {
    assert.equal(ask(bad)?.status, 421, bad);
  }
  assert.equal(ask("evil.example", { viaProxy: true }), null, "the VPN proxy is checked by its secret");
  assert.equal(hostRefusal({ headers: {} }, own), null, "no Host header: not a browser");
  // the attack: the page's own origin equals its own Host, so the cross-site check alone would let it through
  const attack = { method: "POST", headers: { host: "evil.example:18765", origin: "http://evil.example:18765" } };
  assert.equal(csrfRefusal(attack, { listenPort: 18765, sessionLive: true }), null);
  assert.equal(hostRefusal(attack, own)?.status, 421);
  const run = fs.readFileSync(new URL("./run.mjs", import.meta.url), "utf8");
  assert.ok(run.indexOf("hostRefusal(req") > 0 && run.indexOf("hostRefusal(req") < run.indexOf("rejectIfUnsafe(req, res, {"));
});
