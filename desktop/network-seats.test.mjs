import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  booksQuery,
  closeBooks,
  handleBooksRequest,
  initBooks,
  listOnline,
  readNetLog,
  recordLogin,
  rememberLicense,
  ensureLanTimeZone,
} from "./books-server.mjs";

function captureRes() {
  return {
    statusCode: 0,
    body: "",
    setHeader() {},
    end(text) {
      this.body = String(text || "");
    },
  };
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

test("signed-in seats hide session ids, and force sign-out is main-PC only", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-seats-"));
  const previousHost = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = "host-token-test";
  try {
    await initBooks(root);
    rememberLicense({
      state: "active",
      canPost: true,
      maxClients: 4,
      maxCompanies: 1,
      modules: null,
      expiresAt: null,
      trialEndsAt: null,
      nextCheckAt: null,
      offlineUntil: null,
    });
    const phoneId = recordLogin(
      { username: "phone", name: "Phone User", role: "VIEWER", user_id: "p1" },
      "100.89.1.5",
      "device-android-1",
      { ua: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile", viaProxy: false },
    );
    const sessionsFile = path.join(root, "network-sessions.json");
    const stored = JSON.parse(fs.readFileSync(sessionsFile, "utf8"));
    stored[phoneId].lastSeen = new Date(Date.now() - 120_000).toISOString();
    fs.writeFileSync(sessionsFile, JSON.stringify(stored));
    const adminId = recordLogin(
      { username: "ada", name: "Ada", role: "ADMIN", user_id: "a1" },
      "127.0.0.1",
      "",
      { ua: "Mozilla/5.0 Electron/32.0" },
    );

    const listed = listOnline();
    const listedJson = JSON.stringify(listed);
    assert.equal(listedJson.includes("sessionId"), false);
    assert.equal(listed.seatsUsed, 1);
    assert.equal(listed.maxClients, 4);
    assert.equal(listed.online.length, 1);
    const seat = listed.online[0];
    assert.equal(seat.via, "Tailscale");
    assert.equal(seat.app, "Chrome on Android");
    assert.equal(seat.status, "Away");
    assert.equal(seat.device, "device-a");
    assert.equal(Object.hasOwn(seat, "sessionId"), false);

    const viewerId = recordLogin(
      { username: "view", name: "Viewer", role: "VIEWER", user_id: "v1" },
      "10.0.0.8",
      "device-viewer1",
      { ua: "Mozilla/5.0 Chrome/120.0.0.0" },
    );
    const hidden = captureRes();
    await handleBooksRequest(
      httpReq({ ip: "10.0.0.8" }),
      hidden,
      new URL("http://127.0.0.1/__desktop/network"),
      18765,
    );
    assert.equal(hidden.statusCode, 401);
    const hiddenBody = JSON.parse(hidden.body);
    assert.equal("online" in hiddenBody, false);
    assert.equal("log" in hiddenBody, false);

    const viewer = captureRes();
    await handleBooksRequest(
      httpReq({ ip: "10.0.0.8", headers: { "x-sjmr-net-session": viewerId } }),
      viewer,
      new URL("http://127.0.0.1/__desktop/network"),
      18765,
    );
    assert.equal(viewer.statusCode, 401);
    assert.equal("online" in JSON.parse(viewer.body), false);

    const officeAdmin = captureRes();
    await handleBooksRequest(
      httpReq({ ip: "10.0.0.8", headers: { "x-sjmr-net-session": adminId } }),
      officeAdmin,
      new URL("http://127.0.0.1/__desktop/network"),
      18765,
    );
    assert.equal(officeAdmin.statusCode, 200);
    assert.equal(officeAdmin.body.includes("sessionId"), false);

    // Another program on this PC without a sign-in gets no list of people and no sign-in log.
    const stranger = captureRes();
    await handleBooksRequest(httpReq({ ip: "127.0.0.1" }), stranger, new URL("http://127.0.0.1/__desktop/network"), 18765);
    assert.equal(stranger.statusCode, 200);
    assert.deepEqual([JSON.parse(stranger.body).log, JSON.parse(stranger.body).online], [[], []]);

    const main = captureRes();
    await handleBooksRequest(httpReq({ ip: "127.0.0.1", headers: { "x-sjmr-host-token": "host-token-test" } }), main, new URL("http://127.0.0.1/__desktop/network"), 18765);
    assert.equal(main.statusCode, 200);
    assert.equal(main.body.includes("sessionId"), false);
    assert.ok(JSON.parse(main.body).log.length > 0);
    assert.equal(JSON.parse(main.body).online.some((row) => row.status === "Away" && row.via === "Tailscale"), true);

    const refused = captureRes();
    await handleBooksRequest(
      httpReq({
        method: "POST",
        ip: "10.0.0.4",
        headers: { "x-sjmr-host-token": "host-token-test", "x-sjmr-net-session": adminId },
        body: { seatId: seat.seatId },
      }),
      refused,
      new URL("http://127.0.0.1/__desktop/session-signout"),
      18765,
    );
    assert.equal(refused.statusCode, 403);
    assert.equal(listOnline().online.some((row) => row.seatId === seat.seatId), true);

    const forced = captureRes();
    await handleBooksRequest(
      httpReq({
        method: "POST",
        ip: "127.0.0.1",
        headers: { "x-sjmr-host-token": "host-token-test", "x-sjmr-net-session": adminId },
        body: { seatId: seat.seatId },
      }),
      forced,
      new URL("http://127.0.0.1/__desktop/session-signout"),
      18765,
    );
    assert.equal(forced.statusCode, 200, forced.body);
    assert.match(JSON.stringify(readNetLog()), /Forced sign-out of phone \(Tailscale\)/);
    assert.equal(listOnline().online.some((row) => row.seatId === seat.seatId), false);

    const signedOut = captureRes();
    await handleBooksRequest(
      httpReq({ method: "POST", ip: "100.89.1.5", body: { sessionId: phoneId } }),
      signedOut,
      new URL("http://127.0.0.1/__desktop/heartbeat"),
      18765,
    );
    assert.deepEqual(JSON.parse(signedOut.body), { ok: false, signedOut: true });

    const ann = recordLogin(
      { username: "ann", name: "Ann", role: "ADMIN", user_id: "ann" },
      "10.0.0.20",
      "device-windows-1",
      { ua: "Mozilla/5.0 Electron/32.0" },
    );
    const bob = recordLogin(
      { username: "bob", name: "Bob", role: "VIEWER", user_id: "bob" },
      "10.0.0.21",
      "device-bob-1",
      { ua: "Mozilla/5.0 Firefox/120.0" },
    );
    const annRow = listOnline().online.find((row) => row.username === "ann");
    assert.equal(annRow.via, "LAN");
    assert.equal(annRow.app, "SJMR app");
    const mismatch = captureRes();
    await handleBooksRequest(
      httpReq({
        method: "POST",
        ip: "10.0.0.20",
        headers: { "x-sjmr-net-session": ann },
        body: { sessionId: bob },
      }),
      mismatch,
      new URL("http://127.0.0.1/__desktop/logout"),
      18765,
    );
    assert.equal(mismatch.statusCode, 200);
    let map = JSON.parse(fs.readFileSync(sessionsFile, "utf8"));
    assert.equal(Boolean(map[ann].logoutAt), false);
    assert.equal(Boolean(map[bob].logoutAt), false);
    const matched = captureRes();
    await handleBooksRequest(
      httpReq({
        method: "POST",
        ip: "10.0.0.20",
        headers: { "x-sjmr-net-session": ann },
        body: { sessionId: ann },
      }),
      matched,
      new URL("http://127.0.0.1/__desktop/logout"),
      18765,
    );
    assert.equal(matched.statusCode, 200);
    map = JSON.parse(fs.readFileSync(sessionsFile, "utf8"));
    assert.equal(Boolean(map[ann].logoutAt), true);
    assert.equal(Boolean(map[bob].logoutAt), false);

    const zoneRes = captureRes();
    await handleBooksRequest(httpReq({ method: "GET", ip: "10.0.0.9" }), zoneRes, new URL("http://127.0.0.1/__desktop/time-zone"), 18765);
    assert.equal(zoneRes.statusCode, 200);
    const zoneBody = JSON.parse(zoneRes.body);
    assert.equal(typeof zoneBody.timeZone, "string");
    assert.ok(zoneBody.timeZone.length > 1);
    const lanFile = path.join(root, "lan.json");
    fs.writeFileSync(lanFile, JSON.stringify({ enabled: true, openPdfOnServer: false, autoSignout: { enabled: true, hours: 12 } }));
    const filled = ensureLanTimeZone();
    const saved = JSON.parse(fs.readFileSync(lanFile, "utf8"));
    assert.equal(saved.timeZone, filled);
    assert.ok(filled);
    const deniedZone = captureRes();
    await handleBooksRequest(
      httpReq({
        method: "POST",
        ip: "10.0.0.4",
        headers: { "x-sjmr-net-session": viewerId },
        body: { detectTimeZone: true },
      }),
      deniedZone,
      new URL("http://127.0.0.1/__desktop/lan-toggle"),
      18765,
    );
    assert.equal(deniedZone.statusCode, 403);
    await closeBooks();
    fs.rmSync(path.join(root, "books"), { recursive: true, force: true });
    fs.rmSync(path.join(root, "server.ready"), { force: true });
    fs.rmSync(lanFile, { force: true });
    const started = ensureLanTimeZone();
    const fresh = JSON.parse(fs.readFileSync(lanFile, "utf8"));
    // Community edition: a first start writes the time zone only; the office LAN stays off until an administrator turns it on.
    assert.equal(fresh.enabled, false);
    assert.equal(fresh.timeZone, started);
    assert.equal(fresh.lanChosenAt, "");
  } finally {
    rememberLicense({
      state: "none",
      canPost: false,
      maxClients: 0,
      maxCompanies: 0,
      modules: null,
      expiresAt: null,
      trialEndsAt: null,
      nextCheckAt: null,
      offlineUntil: null,
    });
    if (previousHost === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previousHost;
    await closeBooks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
