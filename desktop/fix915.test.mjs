// Fix 915: login and company switching (real books server, real action bundle): nothing of one company goes into another one, a switch that
// fails signs nobody out and leaves no engine behind, and a changed user is changed at once.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { NodeFS } from "@electric-sql/pglite/nodefs";
import * as B from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const host = { "x-sjmr-host-token": "tok-915" }, LAN = "192.168.10.50";
const licence = () => B.rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 9, modules: null });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(pathname, body, headers = {}, ip = "127.0.0.1", method = "POST") {
  const res = { statusCode: 0, body: "", setHeader() {}, end(t) { this.body = String(t || ""); } };
  const req = { method, headers, socket: { remoteAddress: ip }, on(e, fn) { if (e === "data" && body !== undefined) fn(Buffer.from(JSON.stringify(body))); if (e === "end") fn(); } };
  await B.handleBooksRequest(req, res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
}
const staff = (id, username, role = "ADMIN", hash = "plain$same", active = true) => B.booksQuery("insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$3,$4,'{}',$5,$6)", [`s-${id}`, id, username, role, active, hash]);
const signIn = (id, ip = LAN, role = "ADMIN") => B.recordLogin({ username: id, name: id, role, user_id: id }, ip, ip === LAN ? `device-of-${id}-0000000` : "", { ua: "Mozilla Windows" });

/** Two companies: main (Acme) and c2, a copy of it. */
async function withBooks(prepare, work) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix915-"));
  const old = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = host["x-sjmr-host-token"];
  fs.mkdirSync(path.join(root, "books"), { recursive: true });
  try {
    B.resetLoginLocks();
    await B.initBooks(root);
    await B.booksQuery("insert into settings (id, company_name) values ('company', 'Acme') on conflict (id) do update set company_name = 'Acme'");
    await prepare?.();
    await B.closeBooks();
    const second = path.join(root, "books", "companies", "c2", "pgdata");
    fs.mkdirSync(path.dirname(second), { recursive: true });
    fs.cpSync(path.join(root, "books", "pgdata"), second, { recursive: true });
    const reg = B.readCompanyRegistry(root) || { active: "main", companies: [{ id: "main", name: "Acme", path: "books/pgdata" }] };
    B.writeCompanyRegistry(root, { ...reg, companies: [...reg.companies, { id: "c2", name: "Second", path: "books/companies/c2/pgdata", country: "AE" }] });
    await B.initBooks(root);
    licence();
    await work(root, second);
  } finally {
    await B.closeBooks().catch(() => {});
    if (old === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN; else process.env.SJMR_HOST_OPEN_TOKEN = old;
    B.rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test("an action that waits on the internet while the company is switched stops; it never writes into the other company", { timeout: 170000 }, async () => {
  const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
  const bundle = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix915-bundle-"));
  await buildServerFns({ outDir: path.join(bundle, "server-fns") });
  const oldDir = process.env.SJMR_SERVER_FNS_DIR, oldHost = globalThis.__sjmrFnHost;
  process.env.SJMR_SERVER_FNS_DIR = bundle;
  try {
    await withBooks(async () => {
      await staff("ada", "ada");
      await B.booksQuery("update settings set einvoice_enabled = true, einvoice_free_plan = false, einvoice_auto_lock = true where id = 'company'");
      await B.booksQuery("insert into customers (id, customer_code, name) values ('c1','C-1','Alpha')");
      await B.booksQuery("insert into invoices (id, invoice_no, customer_id, total_amount, einvoice_provider, einvoice_env, einvoice_entry_id, einvoice_status) values ('inv1','INV-1','c1',105,'aigentrix','SANDBOX','E1','SUBMITTED')");
    }, async (root) => {
      writeMode(root, "all");
      const look = async () => [(await B.booksQuery("select einvoice_status as s, einvoice_sent_by as b from invoices"))[0], (await B.booksQuery("select count(*)::int as n from audit_logs"))[0].n];
      const refresh = async () => call("/__desktop/fn", { name: "ae-einvoice.refreshProviderStatus", method: "POST", data: { kind: "invoice", id: "inv1" }, userId: "ada" }, { ...host, ...(await windowSessionHeaders("ada", root)) });
      let during = async () => {};
      globalThis.__sjmrFnHost = () => ({ einvoiceProvider: async (op) => {
        if (op === "status") return { ready: true, provider: "aigentrix", providerLabel: "Aigentrix", environment: "SANDBOX", providerCompanyId: "1", keySaved: true, keyHint: "1234", mainWindow: true };
        if (op === "entryStatus") { await during(); return { ok: true, status: "ACKNOWLEDGED", taxStatus: "" }; }
        return { ok: false };
      } });
      await B.booksQuery("select 1"); await call("/__desktop/fn", { name: "masters.getMe", method: "GET", userId: "ada" }, { ...host, ...(await windowSessionHeaders("ada", root)) });
      during = async () => { await B.openCompany("c2", {}); licence(); };
      const cut = await refresh();
      assert.equal(cut.status, 409); assert.equal(cut.json.code, "company-changed"); assert.match(cut.json.error, /nothing goes into the other company/);
      assert.deepEqual(await look(), [{ s: "SUBMITTED", b: null }, 0], "the company that is open now is untouched");
      await B.openCompany("main", {}); licence();
      assert.deepEqual((await look())[0], { s: "SUBMITTED", b: null });
      // there and back again: the action belongs to books that were closed, so it still stops
      during = async () => { await B.openCompany("c2", {}); await B.openCompany("main", {}); licence(); };
      assert.equal((await refresh()).json.code, "company-changed"); assert.equal((await look())[0].s, "SUBMITTED");
      // without a switch it works as before
      during = async () => {};
      const fine = await refresh(); assert.equal(fine.status, 200, JSON.stringify(fine.json)); assert.deepEqual((await look())[0], { s: "ACKNOWLEDGED", b: "ada" });
    });
  } finally {
    globalThis.__sjmrFnHost = oldHost;
    if (oldDir === undefined) delete process.env.SJMR_SERVER_FNS_DIR; else process.env.SJMR_SERVER_FNS_DIR = oldDir;
    fs.rmSync(bundle, { recursive: true, force: true });
  }
});

test("a company that cannot be opened: nobody is signed out, no engine keeps running on it", { timeout: 120000 }, async () => {
  await withBooks(() => staff("ada", "ada"), async (root, second) => {
    const db = new PGlite({ fs: new NodeFS(second) });
    await db.exec("alter table inventory_adjustments rename to ia_kept; create view inventory_adjustments as select * from ia_kept");
    await db.close();
    const engines = () => process.getActiveResourcesInfo().filter((x) => /Worker|MessagePort/.test(x)).length, before = engines();
    const mine = signIn("ada", "127.0.0.1"), other = signIn("ada");
    for (let i = 0; i < 2; i++) {
      const r = await call("/__desktop/companies/open", { id: "c2" }, { ...host, "x-sjmr-net-session": mine });
      assert.equal(r.status, 500);
      assert.ok(B.networkSessionLive(mine) && B.networkSessionLive(other), "the company stayed, so the sign-ins stay");
      assert.equal(B.companySwitchMessage(mine), "");
    }
    assert.equal(engines(), before, "only the open company has an engine");
    assert.equal(fs.existsSync(path.join(second, "postmaster.pid")), false);
    assert.equal(B.readCompanyRegistry(root).active, "main"); assert.equal((await B.booksQuery("select company_name as n from settings"))[0].n, "Acme");
    // a switch that works still signs out the others
    fs.rmSync(second, { recursive: true, force: true }); fs.rmSync(path.join(root, "books", "prepare-problems.json"), { force: true });
    fs.mkdirSync(second, { recursive: true });
    const r = await call("/__desktop/companies/open", { id: "c2" }, { ...host, "x-sjmr-net-session": mine }); assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(B.networkSessionLive(other), null); assert.match(B.companySwitchMessage(other), /company was changed/);
  });
});

test("a user who is changed is changed at once: switched off, another role, a new password", { timeout: 120000 }, async () => {
  await withBooks(async () => { await staff("ada", "ada"); await staff("bob", "bob"); await staff("off", "olduser", "SALES", "plain$same", false); }, async () => {
    const login = (user, password = "same", ip = LAN) => call("/__desktop/login", { username: user, password }, { "x-sjmr-device": `device-of-${user}-0000000`, "user-agent": "Mozilla Windows" }, ip);
    const set = async (what) => { await B.booksQuery(`update staff_users set ${what} where user_id = 'bob'`); await wait(600); };
    const bob = async () => { const r = await login("bob"); assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json.sessionId; };
    const autoOff = (sid) => call("/__desktop/lan-toggle", { autoSignoutHours: 20 }, { "x-sjmr-net-session": sid }, LAN);
    let sid = await bob(); await wait(400); assert.equal(B.networkSessionLive(sid).role, "ADMIN", "the better stored password signs nobody out"); assert.equal((await autoOff(sid)).status, 200);
    await set("role = 'VIEWER'"); assert.equal(B.networkSessionLive(sid).role, "VIEWER"); assert.equal((await autoOff(sid)).status, 403);
    await set("is_active = false"); assert.equal(B.networkSessionLive(sid), null); assert.equal((await autoOff(sid)).status, 401);
    const beat = await call("/__desktop/heartbeat", { sessionId: sid }, {}, LAN); assert.deepEqual([beat.json.signedOut, beat.json.reason], [true, "account"]);
    await set("is_active = true, role = 'ADMIN'"); sid = await bob(); const ada = (await login("ada")).json.sessionId;
    await set("password_hash = 'plain$other'"); assert.equal(B.networkSessionLive(sid), null, "a new password ends the old sign-in"); assert.ok(B.networkSessionLive(ada), "and only of this user");
    // something else about the user changes: nothing happens to the sign-in
    B.resetLoginLocks(); sid = (await login("bob", "other")).json.sessionId; await wait(400); await set("name = 'Robert'"); assert.ok(B.networkSessionLive(sid));
    // the own new password: this window stays, another place signs in again; wrong tries are paused as at sign-in
    const change = (current, next = "fresh1") => call("/__desktop/change-password", { sessionId: sid, current, next }, {}, LAN);
    assert.equal((await change("other")).status, 200); await wait(600); assert.ok(B.networkSessionLive(sid));
    const answers = []; for (let i = 0; i < 7; i++) answers.push((await change(`x${i}`)).json.error); assert.equal(answers[0], "Current password is wrong"); assert.match(answers[6], /paused/); assert.match((await change("fresh1")).json.error, /paused/);
    // a switched-off user name is not told to a stranger
    B.resetLoginLocks(); assert.equal((await login("olduser", "nope")).json.error, "Wrong username or password"); assert.equal((await login("olduser")).json.error, "This account is disabled");
  });
});

test("wiring: forget all is asked before the sign-in ends, a company being made is never removed by a second try, the warning is on every way", () => {
  const read = (p) => fs.readFileSync(path.join(repo, p), "utf8");
  const shell = read("src/components/app-shell.tsx"), end = shell.slice(shell.indexOf("const endSignIn"), shell.indexOf("const signOutAndOpen"));
  assert.ok(end.indexOf("companies/forget") < end.indexOf("Promise.race") && end.indexOf("Promise.race") < end.indexOf("/__desktop/logout") && end.indexOf("/__desktop/logout") < end.indexOf("clearNetSession()"));
  assert.match(read("src/routes/_authed/companies.tsx"), /if \(!\/already being created\/\.test\([^\n]+\)\) await abortNewCompany\(\)/);
  assert.match(read("desktop/books-server.mjs"), /Finish or cancel the company that is already being created\./);
  for (const p of ["src/components/login-form.tsx", "src/components/sign-out-chooser.tsx", "src/routes/_authed/companies.tsx"]) assert.match(read(p), /otherUsers\(/);
});
