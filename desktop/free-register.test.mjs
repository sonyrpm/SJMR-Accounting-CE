// Community Edition, Fix 11: the optional registration sends only what the person wrote, only after Register, and can be changed and deleted.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { forget, handleFreeRegisterRoute, REGISTER_FILE, REGISTER_URL, readFields, readRegistration, register, registrationStatus, skip, versionOf } from "./free-register.mjs";

const url = "https://free.example.test/v1/free/";
const sara = { name: "  Sara \u202eThomas ", email: "sara@example.com", country: "AE", news: true };
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-reg-"));
const read = (p) => fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", p), "utf8");
/** The server of SJMR, made up: one row for one key. */
function server(answer) {
  const s = { calls: [], rows: new Map(), answer };
  s.fetchImpl = async (to, init) => {
    const body = JSON.parse(init.body);
    s.calls.push({ to, init, body });
    if (s.answer) return s.answer();
    if (to.endsWith("/forget")) s.rows.delete(body.key); else s.rows.set(body.key, body);
    return Response.json({ ok: true });
  };
  return s;
}

test("nothing is sent before Register; then only the fields, the version and a private key; the key never reaches a window", async () => {
  const dataRoot = folder(), s = server(), opt = { dataRoot, url, fetchImpl: s.fetchImpl, version: "2026.12.30-beta" };
  assert.deepEqual(registrationStatus(dataRoot, url), { ok: true, offered: true, ask: true, person: null });
  assert.equal(s.calls.length, 0);
  const done = await register({ ...opt, body: sara, now: Date.parse("2026-12-30T08:00:00Z") });
  assert.deepEqual(done, { ok: true, offered: true, ask: false, person: { name: "Sara Thomas", email: "sara@example.com", country: "AE", news: true, at: "2026-12-30T08:00:00.000Z" } });
  assert.equal(s.calls[0].to, url + "register");
  assert.deepEqual(Object.keys(s.calls[0].body).sort(), ["country", "email", "key", "name", "news", "version"]);
  assert.match(s.calls[0].body.key, /^[a-f0-9]{64}$/);
  assert.equal(s.calls[0].body.version, "2026.12.30");
  assert.deepEqual(Object.keys(s.calls[0].init.headers), ["content-type"], "no cookie, token or other header");
  assert.equal(JSON.stringify(registrationStatus(dataRoot, url)).includes(s.calls[0].body.key), false);
  // change: the same row; the first date stays
  const changed = await register({ ...opt, body: { ...sara, name: "Sara T", news: false }, now: Date.parse("2027-01-05T08:00:00Z") });
  assert.deepEqual([s.rows.size, changed.person.name, changed.person.news, changed.person.at], [1, "Sara T", false, "2026-12-30T08:00:00.000Z"]);
  // delete: at SJMR and here; the question does not come back
  assert.deepEqual(await forget(opt), { ok: true, offered: true, ask: false, person: null });
  assert.equal(s.rows.size, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataRoot, REGISTER_FILE), "utf8")), { asked: true });
});

test("no internet: nothing is saved as registered, a repeat uses the same key, and a failed delete keeps the registration", async () => {
  const dataRoot = folder(), s = server(() => { throw new TypeError("fetch failed"); }), opt = { dataRoot, url, fetchImpl: s.fetchImpl, version: "1.0", body: sara };
  const off = await register(opt);
  assert.deepEqual([off.ok, off.again], [false, true]);
  assert.match(off.error, /No internet connection, so nothing was sent/);
  assert.equal(registrationStatus(dataRoot, url).ask, true);
  s.answer = () => { throw Object.assign(new Error("slow"), { name: "TimeoutError" }); };
  assert.match((await register(opt)).error, /did not answer/);
  s.answer = () => new Response("<html>", { status: 502 });
  assert.match((await register(opt)).error, /did not answer/);
  s.answer = () => Response.json({ ok: false, error: "Too many registrations from this internet connection today. Try again tomorrow." }, { status: 429 });
  assert.match((await register(opt)).error, /Try again tomorrow/);
  s.answer = null;
  assert.equal((await register(opt)).ok, true);
  assert.equal(new Set(s.calls.map((c) => c.body.key)).size, 1);
  s.answer = () => { throw new TypeError("fetch failed"); };
  assert.match((await forget(opt)).error, /was not deleted/);
  assert.equal(registrationStatus(dataRoot, url).person.name, "Sara Thomas");
});

test("Skip: never asked again; a try whose answer was lost is taken back; a changed copy without an address asks nothing", async () => {
  const dataRoot = folder(), s = server(), opt = { dataRoot, url, fetchImpl: s.fetchImpl, version: "1.0", body: sara };
  assert.equal((await skip(opt)).ask, false);
  assert.equal(s.calls.length, 0, "Skip alone sends nothing");
  const lost = folder(), t = server(), real = t.fetchImpl;
  await register({ ...opt, dataRoot: lost, fetchImpl: async (...a) => { await real(...a); throw Object.assign(new Error("slow"), { name: "TimeoutError" }); } });
  assert.equal(t.rows.size, 1);
  await skip({ ...opt, dataRoot: lost, fetchImpl: real });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(t.rows.size, 0);
  assert.deepEqual(readRegistration(lost), { asked: true, key: "", person: null });
  assert.deepEqual(registrationStatus(folder(), ""), { ok: true, offered: false, ask: false, person: null });
});

test("wrong fields never leave the PC", async () => {
  const s = server(), dataRoot = folder();
  for (const [bad, words] of [[{ name: "S" }, /name/], [{ email: "sara" }, /e-mail/], [{ email: "a@b.co, c@d.co" }, /e-mail/], [{ country: "Emirates" }, /country/]]) assert.match((await register({ dataRoot, url, fetchImpl: s.fetchImpl, body: { ...sara, ...bad } })).error, words);
  assert.equal(s.calls.length, 0);
  assert.equal(readFields({ ...sara, news: "yes" }).news, false, "news only when it was ticked");
  assert.deepEqual([versionOf(""), versionOf("2026.12.30"), versionOf("dev")], ["0.0", "2026.12.30", "0.0"]);
});

test("the route: only an administrator; big or broken requests are refused", async () => {
  const dataRoot = folder(), s = server();
  const ask = async (text, gate) => {
    const res = { setHeader() {}, end(b) { this.body = JSON.parse(b); } };
    const seen = [];
    await handleFreeRegisterRoute({ async *[Symbol.asyncIterator]() { yield Buffer.from(text); } }, res, { method: "POST", dataRoot, version: "1.0", url, fetchImpl: s.fetchImpl, authorize: async (_r, action) => { seen.push(action); return gate; } });
    assert.deepEqual(seen, ["freeregister.manage"]);
    return res;
  };
  assert.equal((await ask(JSON.stringify({ action: "register", ...sara }), { ok: false, status: 403, error: "Not allowed" })).statusCode, 403);
  assert.equal(s.calls.length, 0);
  assert.equal((await ask("{", { ok: true })).statusCode, 400);
  assert.equal((await ask(JSON.stringify({ x: "x".repeat(5000) }), { ok: true })).statusCode, 400);
  assert.equal((await ask(JSON.stringify({ action: "status" }), { ok: true })).body.ask, true);
  assert.equal((await ask(JSON.stringify({ action: "register", ...sara }), { ok: true })).body.person.name, "Sara Thomas");
  assert.equal(await handleFreeRegisterRoute({}, {}, { method: "GET" }), false);
});

test("wiring: route, gate, setup files, one dialog, the Settings card, and the texts people can read", () => {
  assert.match(REGISTER_URL, /^https:\/\/get\.sjmrsoft\.com\/v1\/free\/$/);
  assert.match(read("desktop/run.mjs"), /"\/__desktop\/free-register"[\s\S]{0,200}handleFreeRegisterRoute/);
  assert.match(read("desktop/server-gate.mjs"), /"freeregister\.manage": \{ adminOnly: true \}/);
  const pack = read("scripts/pack-windows.mjs");
  assert.match(pack, /"free-register\.mjs"/);
  assert.match(pack, /"TRADEMARK\.md"/);
  assert.equal(read("src/components/app-shell.tsx").match(/<FreeRegisterDialog \/>/g).length, 1);
  assert.match(read("src/routes/_authed/settings.tsx"), /isAdminUser \? <FreeRegisterCard \/> : null/);
  assert.match(read("PRIVACY.md"), /## Free registration[\s\S]+free-registration\.json/);
  assert.match(read("README.md"), /\(TRADEMARK\.md\)/);
  assert.match(read("TRADEMARK.md"), /another name and another logo/);
});

test("setup, last page: the two boxes are readable on the dark page and their texts fit", () => {
  const nsi = read("desktop/installer/sjmr-installer.nsi");
  assert.match(nsi, /^!define MUI_FORCECLASSICCONTROLS$/m, "a themed checkbox ignores the light text colour");
  assert.match(nsi, /^!define MUI_FINISHPAGE_TEXT_LARGE$/m);
  for (const name of ["MUI_FINISHPAGE_RUN_TEXT", "MUI_FINISHPAGE_SHOWREADME_TEXT"]) assert.ok(nsi.match(new RegExp(`${name} "([^"]+)"`))[1].length <= 42, `${name} is one line`);
  assert.doesNotMatch(nsi, /admin \/ admin/, "a new company chooses its own password");
});
