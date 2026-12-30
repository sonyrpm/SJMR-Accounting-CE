// Community edition: office LAN for up to 5 client PCs or phones, up to 5 companies. LAN starts off; only an administrator on
// the main PC turns it on, and an older lan.json that says enabled: true (written at first start) never opens the books by itself.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  clientLimitDecision,
  closeBooks,
  companyLimitDecision,
  ensureLanTimeZone,
  handleBooksRequest,
  initBooks,
  lanChoiceOn,
  lanInfo,
  readLanSettings,
  recordLogin,
} from "./books-server.mjs";
import { freeLicenseState } from "./license-core.mjs";
import { lanBindAddress } from "./lan-bind.mjs";

function captureRes() {
  return { statusCode: 0, body: "", setHeader() {}, end(text) { this.body = String(text || ""); } };
}

function httpReq({ method = "GET", ip = "127.0.0.1", headers = {}, body = null } = {}) {
  return {
    method,
    headers,
    socket: { remoteAddress: ip },
    on(event, fn) {
      if (body != null && event === "data") fn(Buffer.from(JSON.stringify(body)));
      if (event === "end") fn();
    },
  };
}

async function toggle(req) {
  const res = captureRes();
  await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/lan-toggle"), 18765);
  return { status: res.statusCode, body: JSON.parse(res.body || "{}") };
}

test("only an administrator's choice turns the LAN on", () => {
  assert.equal(lanChoiceOn(null), false);
  assert.equal(lanChoiceOn({ enabled: true }), false, "first-start file without a choice");
  assert.equal(lanChoiceOn({ enabled: true, lanChosenAt: "" }), false);
  assert.equal(lanChoiceOn({ enabled: false, lanChosenAt: "2026-12-21T10:00:00.000Z" }), false);
  assert.equal(lanChoiceOn({ enabled: true, lanChosenAt: "2026-12-21T10:00:00.000Z" }), true);
  assert.equal(lanBindAddress(lanChoiceOn({ enabled: true })), "127.0.0.1");
});

test("the fixed licence allows 5 client devices and 5 companies", () => {
  const lic = freeLicenseState();
  assert.equal(lic.maxClients, 5);
  assert.equal(lic.maxCompanies, 5);
  assert.equal(companyLimitDecision(4, lic.maxCompanies).ok, true);
  assert.equal(companyLimitDecision(5, lic.maxCompanies).error, "SJMR Accounting Community allows 5 companies.");
  assert.equal(companyLimitDecision(5, lic.maxCompanies, "native").ok, false, "PostgreSQL does not lift the Community limit");
  const now = Date.now();
  const sessions = {};
  for (let i = 1; i <= 5; i += 1) {
    sessions[`s${i}`] = { device: `phone-${i}`, ip: `192.168.1.${10 + i}`, loginAt: new Date(now).toISOString(), lastSeen: new Date(now).toISOString() };
  }
  sessions.main = { device: "", ip: "127.0.0.1", loginAt: new Date(now).toISOString(), lastSeen: new Date(now).toISOString() };
  const sixth = clientLimitDecision({ sessions, deviceId: "phone-6", ip: "192.168.1.30", loopback: false, maxClients: lic.maxClients, now, idleMs: 60_000 });
  assert.equal(sixth.ok, false);
  assert.match(sixth.error, /allows 5 office PCs or phones at the same time/);
  assert.equal(clientLimitDecision({ sessions, deviceId: "phone-3", ip: "192.168.1.13", loopback: false, maxClients: 5, now, idleMs: 60_000 }).ok, true, "a device already signed in keeps its seat");
  assert.equal(clientLimitDecision({ sessions, deviceId: "", ip: "127.0.0.1", loopback: true, maxClients: 5, now, idleMs: 60_000 }).ok, true, "the main PC never uses a seat");
  delete sessions.s5;
  assert.equal(clientLimitDecision({ sessions, deviceId: "phone-6", ip: "192.168.1.30", loopback: false, maxClients: 5, now, idleMs: 60_000 }).ok, true);
});

test("LAN starts off and only an administrator on the main PC turns it on or off", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-ce-lan-"));
  try {
    await initBooks(root);
    ensureLanTimeZone();
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "lan.json"), "utf8")).enabled, false);
    assert.equal(readLanSettings().enabled, false);
    assert.deepEqual(lanInfo(18765).urls, []);

    // an older first-start file with enabled: true does not open the books
    const saved = JSON.parse(fs.readFileSync(path.join(root, "lan.json"), "utf8"));
    fs.writeFileSync(path.join(root, "lan.json"), JSON.stringify({ ...saved, enabled: true }));
    assert.equal(readLanSettings().enabled, false);
    assert.equal(lanInfo(18765).enabled, false);

    const adminHere = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "a1" }, "127.0.0.1", "", { ua: "Mozilla/5.0 Electron/32.0" });
    const adminPhone = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "a1" }, "192.168.1.20", "device-phone", { ua: "Mozilla/5.0 (Linux; Android 14) Chrome/120.0.0.0 Mobile" });
    const viewerHere = recordLogin({ username: "view", name: "Viewer", role: "VIEWER", user_id: "v1" }, "127.0.0.1", "", { ua: "Mozilla/5.0 Electron/32.0" });

    const fromPhone = await toggle(httpReq({ method: "POST", ip: "192.168.1.20", headers: { "x-sjmr-net-session": adminPhone }, body: { enabled: false } }));
    assert.equal(fromPhone.status, 403, "never from a client device, even an administrator");
    const noSession = await toggle(httpReq({ method: "POST", body: { enabled: true } }));
    assert.equal(noSession.status, 403);
    const viewer = await toggle(httpReq({ method: "POST", headers: { "x-sjmr-net-session": viewerHere }, body: { enabled: true } }));
    assert.equal(viewer.status, 403);
    const pdfViewer = await toggle(httpReq({ method: "POST", headers: { "x-sjmr-net-session": viewerHere }, body: { openPdfOnServer: true } }));
    assert.equal(pdfViewer.status, 403);
    assert.equal(readLanSettings().enabled, false);

    const on = await toggle(httpReq({ method: "POST", headers: { "x-sjmr-net-session": adminHere }, body: { enabled: true } }));
    assert.equal(on.status, 200);
    assert.match(on.body.note, /Restart the program on the main PC/);
    assert.equal(readLanSettings().enabled, true);
    assert.ok(readLanSettings().lanChosenAt);
    assert.equal(lanInfo(18765).enabled, true);

    const off = await toggle(httpReq({ method: "POST", headers: { "x-sjmr-net-session": adminHere }, body: { enabled: false } }));
    assert.equal(off.status, 200);
    assert.equal(readLanSettings().enabled, false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "lan.json"), "utf8")).lanChosenAt, "");
  } finally {
    await closeBooks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
