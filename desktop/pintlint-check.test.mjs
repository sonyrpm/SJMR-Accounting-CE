import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createPintlintChecker } from "./pintlint-check.mjs";
import { decideDesktopAccess, handlePintlintRoute } from "./server-gate.mjs";

const ID = { installId: "11111111-2222-4333-8444-555555555555", licenseId: "lic-1" };
const reply = (status, body) => async () => new Response(JSON.stringify(body), { status });

// Fix 267. The main PC adds the licence identity and asks the licence server; the PintLint key is never here.

test("the check posts the file with this installation's identity and returns the findings", async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url, body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ ok: true, valid: false, errors: [{ rule: "IBR-1", message: "m", fix: "f", path: "/p" }], warnings: [], spec: "PINT AE 1.0.4" }), { status: 200 });
  };
  const c = createPintlintChecker({ api: "https://lic.example/", licence: () => ID, fetchImpl });
  const r = await c.check("  <Invoice/>  ");
  assert.equal(seen.url, "https://lic.example/v1/pintlint/check");
  assert.deepEqual(seen.body, { ...ID, xml: "<Invoice/>" });
  assert.equal(r.ok, true);
  assert.equal(r.valid, false);
  assert.equal(r.errors[0].rule, "IBR-1");
});

test("plain-words answers when there is nothing to check, no licence, no network, or the licence server says no", async () => {
  const none = createPintlintChecker({ api: "x", licence: () => ID, fetchImpl: reply(200, {}) });
  assert.equal((await none.check("")).error, "There is no e-invoice file to check.");
  assert.equal((await none.check("<a>" + "x".repeat(300001))).error, "The e-invoice file is too large to check.");
  const trial = createPintlintChecker({ api: "x", licence: () => null, fetchImpl: reply(200, {}) });
  assert.match((await trial.check("<a/>")).error, /activated licence/);
  const down = createPintlintChecker({ api: "x", licence: () => ID, fetchImpl: async () => { throw new Error("offline"); } });
  assert.match((await down.check("<a/>")).error, /Could not reach the licence server/);
  const off = createPintlintChecker({ api: "x", licence: () => ID, fetchImpl: reply(403, { ok: false, error: "Checking an e-invoice with PintLint is switched off for this licence." }) });
  assert.equal((await off.check("<a/>")).error, "Checking an e-invoice with PintLint is switched off for this licence.");
  const limited = createPintlintChecker({ api: "x", licence: () => ID, fetchImpl: reply(429, { ok: false, limited: true, error: "The daily limit for PintLint checks (3) is reached. Try again tomorrow." }) });
  assert.match((await limited.check("<a/>")).error, /daily limit for PintLint checks \(3\)/);
  const seat = createPintlintChecker({ api: "x", licence: () => ID, fetchImpl: reply(404, { ok: false }) });
  assert.match((await seat.check("<a/>")).error, /licence is not active/);
});

test("the offer: shown only when the licence server says enabled; every trouble means not offered", async () => {
  let body;
  const on = createPintlintChecker({ api: "x", licence: () => ID, fetchImpl: async (u, init) => { body = JSON.parse(init.body); return new Response(JSON.stringify({ ok: true, enabled: true, max: 5, used: 2 }), { status: 200 }); } });
  assert.deepEqual(await on.available(), { ok: true, enabled: true, max: 5, used: 2 });
  assert.equal(body.probe, true);
  assert.equal(body.xml, undefined);
  const off = createPintlintChecker({ api: "x", licence: () => ID, fetchImpl: reply(200, { ok: true, enabled: false, max: 10, used: 0 }) });
  assert.equal((await off.available()).enabled, false);
  assert.equal((await createPintlintChecker({ api: "x", licence: () => null, fetchImpl: reply(200, {}) }).available()).enabled, false);
  assert.equal((await createPintlintChecker({ api: "x", licence: () => ID, fetchImpl: async () => { throw new Error("x"); } }).available()).enabled, false);
  assert.equal((await createPintlintChecker({ api: "x", licence: () => ID, fetchImpl: reply(403, {}) }).available()).enabled, false);
});

function fakeReq(json) {
  const req = new EventEmitter();
  req.headers = {};
  setImmediate(() => {
    req.emit("data", Buffer.from(JSON.stringify(json)));
    req.emit("end");
  });
  return req;
}
const fakeRes = () => ({ headers: {}, statusCode: 0, body: "", setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; this.writableEnded = true; } });

test("any signed-in user, nobody else; status asks the offer, otherwise the file is checked", async () => {
  assert.equal(decideDesktopAccess({ action: "pintlint.check", staff: { role: "VIEWER", permissions: "{}", username: "v" } }).ok, true);
  assert.equal(decideDesktopAccess({ action: "pintlint.check", staff: null }).status, 401);
  const calls = [];
  const pintlint = { available: async () => { calls.push("status"); return { ok: true, enabled: true, max: 3, used: 1 }; }, check: async (xml) => { calls.push("check:" + xml); return { ok: true, valid: true, errors: [], warnings: [], spec: "" }; } };
  const denied = fakeRes();
  await handlePintlintRoute(fakeReq({ xml: "<a/>" }), denied, { method: "POST", pintlint, authorize: async () => ({ ok: false, status: 401, error: "Sign in first." }) });
  assert.equal(denied.statusCode, 401);
  assert.deepEqual(calls, []);
  const status = fakeRes();
  await handlePintlintRoute(fakeReq({ action: "status" }), status, { method: "POST", pintlint, authorize: async () => ({ ok: true }) });
  assert.equal(JSON.parse(status.body).enabled, true);
  const checked = fakeRes();
  await handlePintlintRoute(fakeReq({ xml: "<a/>" }), checked, { method: "POST", pintlint, authorize: async () => ({ ok: true }) });
  assert.equal(JSON.parse(checked.body).valid, true);
  assert.deepEqual(calls, ["status", "check:<a/>"]);
  assert.equal(await handlePintlintRoute(fakeReq({}), fakeRes(), { method: "GET", pintlint, authorize: async () => ({ ok: true }) }), false);
});

test("wiring: run.mjs serves /__desktop/pintlint with the licence identity; the pack ships the file", () => {
  const run = readFileSync(new URL("./run.mjs", import.meta.url), "utf8");
  assert.match(run, /createPintlintChecker\(\{[\s\S]*licence: cloudLicenceIdentity/);
  assert.match(run, /url\.pathname === "\/__desktop\/pintlint"/);
  const pack = readFileSync(new URL("../scripts/pack-windows.mjs", import.meta.url), "utf8");
  assert.equal((pack.match(/pintlint-check\.mjs/g) || []).length, 3);
  assert.doesNotMatch(readFileSync(new URL("./pintlint-check.mjs", import.meta.url), "utf8"), /api\.pintlint\.com|X-API-Key/i);
});
