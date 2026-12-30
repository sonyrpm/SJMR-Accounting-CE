// Community Edition: the anonymous install count sends only a random number, the version and "free", and nothing when it is off.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CHOICE_FILE, COUNT_URL, DATA_CHOICE_FILE, EVERY_MS, STATE_FILE, countBody, countUrlOk, dueNow, handleInstallCountRoute, installCountStatus,
  readChoice, readState, sendInstallCount, writeChoice,
} from "./install-count.mjs";

const URL_OK = "https://stats.example.test/v1/ping";
const here = path.dirname(fileURLToPath(import.meta.url));

function dirs(enabled = true) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-count-"));
  const root = path.join(base, "app");
  const data = path.join(base, "data");
  fs.mkdirSync(root);
  fs.mkdirSync(data);
  if (enabled) writeChoice(root, data, true);
  return { root, data };
}

function recorder(status = 200) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { ok: status >= 200 && status < 300, status };
  };
  return { calls, fetchImpl };
}

test("the message holds only the random number, the version and the word free", async () => {
  const { root, data } = dirs();
  const { calls, fetchImpl } = recorder();
  const r = await sendInstallCount({ root, dataRoot: data, version: "2026.12.20", url: URL_OK, fetchImpl });
  assert.deepEqual(r, { sent: true, reason: "" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, URL_OK);
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(Object.keys(calls[0].body).sort(), ["edition", "id", "version"]);
  assert.match(calls[0].body.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(calls[0].body.version, "2026.12.20");
  assert.equal(calls[0].body.edition, "free");
  assert.deepEqual(Object.keys(calls[0].init.headers), ["content-type"], "no cookie, token or other header");
  const state = readState(data);
  assert.equal(state.id, calls[0].body.id, "the same number is kept for the next week");
  assert.equal(state.lastVersion, "2026.12.20");
});

test("once a week, again when the version changes, and the same random number each time", async () => {
  const { root, data } = dirs();
  const { calls, fetchImpl } = recorder();
  const t0 = Date.parse("2026-12-20T08:00:00Z");
  await sendInstallCount({ root, dataRoot: data, version: "1", url: URL_OK, fetchImpl, now: t0 });
  assert.equal((await sendInstallCount({ root, dataRoot: data, version: "1", url: URL_OK, fetchImpl, now: t0 + 60_000 })).reason, "not-due");
  await sendInstallCount({ root, dataRoot: data, version: "2", url: URL_OK, fetchImpl, now: t0 + 120_000 });
  await sendInstallCount({ root, dataRoot: data, version: "2", url: URL_OK, fetchImpl, now: t0 + 120_000 + EVERY_MS });
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls.map((c) => c.body.id)).size, 1);
  assert.equal(dueNow({ id: "x", lastSent: "", lastVersion: "" }, "1"), true);
});

test("off: nothing is sent and the random number is deleted; explicit consent required", async () => {
  const { root, data } = dirs(false);
  fs.writeFileSync(path.join(root, "install-count.txt"), "on");
  assert.equal(readChoice(root, data), false);
  assert.equal((await sendInstallCount({ root, dataRoot: data, version:"1", fetchImpl: recorder().fetchImpl })).reason, "off");
  writeChoice(root, data, true);
  const { calls, fetchImpl } = recorder();
  await sendInstallCount({ root, dataRoot: data, version: "1", url: URL_OK, fetchImpl });
  assert.ok(fs.existsSync(path.join(data, STATE_FILE)));
  writeChoice(root, data, false);
  assert.equal(fs.readFileSync(path.join(data, DATA_CHOICE_FILE), "utf8").trim(), "off", "Settings saves in the data folder");
  assert.equal(fs.readFileSync(path.join(root, CHOICE_FILE), "utf8").trim(), "off", "and in the install folder when it can");
  assert.equal(fs.existsSync(path.join(data, STATE_FILE)), false);
  const r = await sendInstallCount({ root, dataRoot: data, version: "9", url: URL_OK, fetchImpl });
  assert.equal(r.reason, "off");
  assert.equal(calls.length, 1);
  writeChoice(root, data, true);
  assert.equal(readChoice(root, data), true);
});

test("Program Files is read-only: the switch still saves in the data folder, and the newer choice wins", async () => {
  const { root, data } = dirs();
  // An install folder that cannot be written by anyone (a path under a plain file), like Program Files for a normal user.
  const blocker = path.join(root, "not-a-folder");
  fs.writeFileSync(blocker, "x");
  const locked = path.join(blocker, "app");
  writeChoice(locked, data, false);
  assert.equal(fs.readFileSync(path.join(data, DATA_CHOICE_FILE), "utf8").trim(), "off");
  assert.equal(readChoice(locked, data), false);
  const { calls, fetchImpl } = recorder();
  assert.equal((await sendInstallCount({ root: locked, dataRoot: data, version: "1", url: URL_OK, fetchImpl })).reason, "off");
  assert.equal(calls.length, 0);
  assert.equal(installCountStatus({ root: locked, dataRoot: data, url: URL_OK }).enabled, false);

  // Setup's install folder copy and Settings' data folder copy: the newer one counts.
  fs.writeFileSync(path.join(root, CHOICE_FILE), "on\r\n");
  const earlier = new Date(Date.now() - 60_000);
  fs.utimesSync(path.join(root, CHOICE_FILE), earlier, earlier);
  assert.equal(readChoice(root, data), false, "Settings turned it off after setup");
  const later = new Date(Date.now() + 60_000);
  fs.utimesSync(path.join(root, CHOICE_FILE), later, later);
  assert.equal(readChoice(root, data), true, "a later setup ticked it again");
});

test("no address, a plain-http address or a failed send changes nothing", async () => {
  const { root, data } = dirs();
  const { calls, fetchImpl } = recorder(500);
  assert.equal((await sendInstallCount({ root, dataRoot: data, version: "1", url: "", fetchImpl })).reason, "no-address");
  assert.equal((await sendInstallCount({ root, dataRoot: data, version: "1", url: "http://stats.example.test/v1/ping", fetchImpl })).reason, "no-address");
  assert.equal(countUrlOk("https://user:pw@stats.example.test/"), false);
  assert.equal((await sendInstallCount({ root, dataRoot: data, version: "1", url: URL_OK, fetchImpl })).reason, "refused");
  assert.equal(calls.length, 1);
  assert.equal(readState(data).id, calls[0].body.id);
  assert.equal(readState(data).lastSent, "");
  await sendInstallCount({ root, dataRoot: data, version: "1", url: URL_OK, fetchImpl });
  assert.equal(calls[1].body.id, calls[0].body.id);
  const offline = await sendInstallCount({ root, dataRoot: data, version: "1", url: URL_OK, fetchImpl: async () => { throw new Error("offline"); } });
  assert.equal(offline.reason, "offline");
  assert.deepEqual(countBody("id", "x".repeat(50)).version.length, 32);
});

test("the Settings route: status for a signed-in user, on or off only for an administrator", async () => {
  const { root, data } = dirs();
  const reply = () => {
    const res = { statusCode: 0, headers: {}, body: "", setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
    return res;
  };
  const req = (body) => ({ async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } });
  const seen = [];
  const authorize = async (_req, action) => { seen.push(action); return action === "installcount.settings" ? { ok: false, status: 403, error: "Not allowed" } : { ok: true }; };
  let res = reply();
  await handleInstallCountRoute(req({ action: "settings", enabled: false }), res, { method: "POST", authorize, root, dataRoot: data, url: URL_OK });
  assert.equal(res.statusCode, 403);
  assert.equal(readChoice(root, data), true, "a staff user cannot turn it off");
  res = reply();
  await handleInstallCountRoute(req({ action: "status" }), res, { method: "POST", authorize, root, dataRoot: data, url: URL_OK });
  assert.deepEqual(JSON.parse(res.body), { ok: true, enabled: true, configured: true, lastSent: "" });
  const admin = async () => ({ ok: true });
  res = reply();
  await handleInstallCountRoute(req({ action: "settings", enabled: false }), res, { method: "POST", authorize: admin, root, dataRoot: data, url: URL_OK });
  assert.equal(JSON.parse(res.body).enabled, false);
  assert.deepEqual(seen, ["installcount.settings", "installcount.status"]);
  assert.deepEqual(installCountStatus({ root, dataRoot: data, url: "" }).configured, false);
});

test("wiring: the books service starts the count, the gate knows both actions, setup and Settings offer the switch", () => {
  const run = fs.readFileSync(path.join(here, "run.mjs"), "utf8");
  assert.match(run, /startInstallCount\(\{ root, dataRoot, version: readBuildInfo\(root\)\.version \}\)/);
  assert.match(run, /"\/__desktop\/install-count"/);
  const gate = fs.readFileSync(path.join(here, "server-gate.mjs"), "utf8");
  assert.match(gate, /"installcount\.status": \{ signedIn: true \}/);
  assert.match(gate, /"installcount\.settings": \{ adminOnly: true \}/);
  const nsi = fs.readFileSync(path.join(here, "installer", "sjmr-installer.nsi"), "utf8");
  assert.match(nsi, /MUI_FINISHPAGE_SHOWREADME_TEXT "Share install statistics \(optional\)"/);
  assert.match(nsi, /MUI_PAGE_CUSTOMFUNCTION_LEAVE InstallCountFinishLeave\s+!insertmacro MUI_PAGE_FINISH/);
  assert.match(nsi, /GetOptions\} \$R0 "\/INSTALLCOUNT="/);
  assert.match(nsi, /\$\{IfNot\} \$\{FileExists\} "\$INSTDIR\\install-consent\.txt"\s+\$\{AndIfNot\} \$\{FileExists\} "\$DataDir\\install-consent\.txt"\s+Push "off"/, "a fresh install starts off; an update keeps the choice");
  assert.match(nsi, /FileOpen \$0 "\$DataDir\\install-consent\.txt" w/, "setup also writes the data folder copy that Settings changes");
  const card = fs.readFileSync(path.join(here, "..", "src", "components", "install-count-card.tsx"), "utf8");
  assert.match(card, /random\s+install number/);
  assert.match(fs.readFileSync(path.join(here, "..", "src", "routes", "_authed", "settings.tsx"), "utf8"), /<InstallCountCard admin=\{isAdminUser\} \/>/);
  assert.equal(typeof COUNT_URL, "string");
});
