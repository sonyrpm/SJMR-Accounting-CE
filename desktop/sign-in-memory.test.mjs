import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  booksQuery,
  closeBooks,
  companySwitchMessage,
  handleBooksRequest,
  initBooks,
  networkSessionLive,
  openCompany,
  readCompanyRegistry,
  recordLogin,
  recordLogout,
  resetLoginLocks,
  writeLanSettings,
} from "./books-server.mjs";
import { createParkStore, normalizeRemember, rememberUpdate, staffFingerprint } from "./sign-in-memory.mjs";

const HOUR = 3600000;

function staff(userId, role = "ADMIN", hash = "plain$one", active = true) {
  return { user_id: userId, role, password_hash: hash, is_active: active };
}

function session(userId, name, extra = {}) {
  return {
    username: name.toLowerCase(),
    name,
    role: "ADMIN",
    userId,
    loginAt: "2026-10-20T08:00:00.000Z",
    lastSeen: "2026-10-20T08:00:00.000Z",
    ...extra,
  };
}

test("remember settings: off by default, hours 1 to 12 only", () => {
  assert.deepEqual(normalizeRemember(undefined), { enabled: false, hours: 12 });
  assert.deepEqual(normalizeRemember({ enabled: true, hours: 5 }), { enabled: true, hours: 5 });
  assert.deepEqual(normalizeRemember({ enabled: true, hours: 99 }), { enabled: true, hours: 12 });
  assert.equal(rememberUpdate({ rememberSignInHours: 13 }, null).ok, false);
  assert.equal(rememberUpdate({ rememberSignInHours: 0 }, null).ok, false);
  assert.equal(rememberUpdate({ rememberSignInHours: 1.5 }, null).ok, false);
  assert.equal(rememberUpdate({ rememberSignInEnabled: "yes" }, null).ok, false);
  const on = rememberUpdate({ rememberSignInEnabled: true, rememberSignInHours: 8 }, null);
  assert.deepEqual(on.rememberSignIn, { enabled: true, hours: 8 });
  assert.equal(rememberUpdate({}, { enabled: true, hours: 3 }).changed, false);
});

test("a parked sign-in comes back only for the same company, inside the hours, for the same unchanged user", () => {
  const store = createParkStore();
  const now = 1_000_000_000;
  const rows = [staff("u1"), staff("u2")];
  const sessions = { s1: session("u1", "Ada"), s2: session("u2", "Bob"), gone: session("u1", "Ada", { logoutAt: "x" }) };
  assert.equal(store.park("A", sessions, rows, now, () => true), 2);

  // another company never gets A's sign-ins
  assert.deepEqual(store.take("B", rows, 12, now + 1000), {});
  // inside the hours, same users: both come back, and it is a one-time hand-back
  const back = store.take("A", rows, 12, now + 2 * HOUR);
  assert.deepEqual(Object.keys(back).sort(), ["s1", "s2"]);
  assert.deepEqual(store.take("A", rows, 12, now + 2 * HOUR), {});

  // past the hours: nothing
  store.park("A", sessions, rows, now, () => true);
  assert.deepEqual(store.take("A", rows, 12, now + 12 * HOUR + 1), {});

  // password changed, role changed, user disabled, user removed: only the untouched user comes back
  store.park("A", sessions, rows, now, () => true);
  const changed = [staff("u1", "ADMIN", "plain$two"), staff("u2", "ADMIN", "plain$one", false)];
  assert.deepEqual(store.take("A", changed, 12, now + HOUR), {});
  store.park("A", sessions, rows, now, () => true);
  assert.deepEqual(Object.keys(store.take("A", [staff("u1", "SALES"), staff("u2")], 12, now + HOUR)), ["s2"]);
  store.park("A", sessions, rows, now, () => true);
  assert.deepEqual(Object.keys(store.take("A", [staff("u2")], 12, now + HOUR)), ["s2"]);
});

test("the summary names users and the time limit but never a session id", () => {
  const store = createParkStore();
  const now = 5_000_000;
  store.park("A", { secretid1234567890: session("u1", "Ada") }, [staff("u1")], now, () => true);
  const out = store.summary(6, now + HOUR);
  assert.deepEqual(out.A.users, ["Ada"]);
  assert.equal(out.A.until, new Date(now + 6 * HOUR).toISOString());
  assert.equal(JSON.stringify(out).includes("secretid"), false);
  assert.deepEqual(store.summary(6, now + 7 * HOUR), {});
  assert.equal(store.size(), 0);
});

test("forget and clear remove parked sign-ins; a fingerprint depends on user, role and password", () => {
  const store = createParkStore();
  store.park("A", { s1: session("u1", "Ada") }, [staff("u1")], 1, () => true);
  store.park("B", { s2: session("u2", "Bob") }, [staff("u2")], 1, () => true);
  store.forget("A");
  assert.equal(store.size(), 1);
  store.clear();
  assert.equal(store.size(), 0);
  assert.notEqual(staffFingerprint(staff("u1")), staffFingerprint(staff("u1", "ADMIN", "plain$other")));
  assert.notEqual(staffFingerprint(staff("u1")), staffFingerprint(staff("u1", "SALES")));
  assert.notEqual(staffFingerprint(staff("u1")), staffFingerprint(staff("u9")));
});

function tmpRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-rs-"));
  fs.mkdirSync(path.join(root, "books"), { recursive: true });
  fs.writeFileSync(path.join(root, "books", "server-functions.json"), '{"mode":"off"}\n');
  return root;
}

async function addStaff(id, userId, username, hash = "plain$same") {
  await booksQuery(
    `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash)
     values ($1, $2, $3, $4, 'ADMIN', '{}', true, $5)`,
    [id, userId, username, username[0].toUpperCase() + username.slice(1), hash],
  );
}


/** One value per table (row count + md5 of every row), to prove a switch changed no data in either company. */
async function booksFingerprint() {
  const tables = (await booksQuery("select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name")).map((r) => r.table_name);
  const out = {};
  for (const name of tables) {
    const rows = await booksQuery(`select count(*)::int as n, coalesce(md5(string_agg(t::text, '' order by t::text)), '') as h from "${name}" t`);
    out[name] = `${rows[0].n}:${rows[0].h}`;
  }
  return out;
}

test("switching A -> B -> A keeps each company's own sign-in and its own data (real books)", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Alpha')");
    await booksQuery("insert into customers (id, customer_code, name) values ('a1', 'A1', 'Alpha customer')");
    await addStaff("staff-ada", "ada-1", "ada");
    await closeBooks();
    await initBooks(root);
    const reg = readCompanyRegistry(root);
    reg.companies.push({ id: "shop", name: "Shop", path: "books/companies/shop/pgdata", country: "AE", createdAt: "2026-10-05T00:00:00.000Z" });
    fs.mkdirSync(path.join(root, "books", "companies", "shop", "pgdata"), { recursive: true });
    fs.writeFileSync(path.join(root, "books", "companies.json"), JSON.stringify(reg, null, 2));
    writeLanSettings({ enabled: true, rememberSignIn: { enabled: true, hours: 12 } });

    const sidA = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "ada-1" }, "127.0.0.1", "");
    assert.ok(networkSessionLive(sidA));
    const fingerprintA = await booksFingerprint();

    await openCompany("shop", { sessionId: sidA });
    // company B never accepts A's sign-in
    assert.equal(networkSessionLive(sidA), null);
    assert.equal(fs.readFileSync(path.join(root, "network-sessions.json"), "utf8"), "{}");
    assert.equal(companySwitchMessage(sidA), "The company was changed. Sign in again.");
    await addStaff("staff-bob", "bob-1", "bob");
    await booksQuery("insert into customers (id, customer_code, name) values ('b1', 'B1', 'Shop customer')");
    const sidB = recordLogin({ username: "bob", name: "Bob", role: "ADMIN", user_id: "bob-1" }, "127.0.0.1", "");
    assert.ok(networkSessionLive(sidB));
    const fingerprintB = await booksFingerprint();

    await openCompany("main", { sessionId: sidB });
    // back in A: A's own sign-in is live again with no login, B's is not accepted
    assert.ok(networkSessionLive(sidA));
    assert.equal(networkSessionLive(sidB), null);
    assert.equal(companySwitchMessage(sidA), "");
    // no data crossed over: every table of A is byte-for-byte what it was before the round trip
    assert.deepEqual(await booksFingerprint(), fingerprintA);
    assert.deepEqual((await booksQuery("select name from customers order by id")).map((r) => r.name), ["Alpha customer"]);
    assert.equal((await booksQuery("select company_name from settings where id = 'company'"))[0].company_name, "Alpha");

    await openCompany("shop", { sessionId: sidA });
    assert.ok(networkSessionLive(sidB));
    assert.equal(networkSessionLive(sidA), null);
    assert.deepEqual((await booksQuery("select name from customers order by id")).map((r) => r.name), ["Shop customer"]);
    assert.deepEqual(await booksFingerprint(), fingerprintB);

    // a sign-out made before the switch stays a sign-out
    recordLogout(sidB, "127.0.0.1");
    await openCompany("main", { sessionId: sidB });
    await openCompany("shop", { sessionId: sidA });
    assert.equal(networkSessionLive(sidB), null);
  } finally {
    resetLoginLocks();
    await closeBooks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("with the switch Off a company change signs everyone out, exactly as before", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Alpha')");
    await addStaff("staff-ada", "ada-1", "ada");
    await closeBooks();
    await initBooks(root);
    const reg = readCompanyRegistry(root);
    reg.companies.push({ id: "shop", name: "Shop", path: "books/companies/shop/pgdata", country: "AE", createdAt: "2026-10-05T00:00:00.000Z" });
    fs.mkdirSync(path.join(root, "books", "companies", "shop", "pgdata"), { recursive: true });
    fs.writeFileSync(path.join(root, "books", "companies.json"), JSON.stringify(reg, null, 2));
    writeLanSettings({ enabled: true, rememberSignIn: { enabled: false, hours: 12 } });
    const sid = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "ada-1" }, "127.0.0.1", "");
    await openCompany("shop");
    assert.equal(companySwitchMessage(sid), "The company was changed. Sign in again.");
    await openCompany("main");
    assert.equal(networkSessionLive(sid), null);
  } finally {
    resetLoginLocks();
    await closeBooks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("only the window that switches keeps its sign-in; other users and a disabled or downgraded user are signed out", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Alpha')");
    await addStaff("staff-ada", "ada-1", "ada");
    await addStaff("staff-eve", "eve-1", "eve");
    await addStaff("staff-sam", "sam-1", "sam");
    await closeBooks();
    await initBooks(root);
    const reg = readCompanyRegistry(root);
    reg.companies.push({ id: "shop", name: "Shop", path: "books/companies/shop/pgdata", country: "AE", createdAt: "2026-10-05T00:00:00.000Z" });
    fs.mkdirSync(path.join(root, "books", "companies", "shop", "pgdata"), { recursive: true });
    fs.writeFileSync(path.join(root, "books", "companies.json"), JSON.stringify(reg, null, 2));
    writeLanSettings({ enabled: true, rememberSignIn: { enabled: true, hours: 12 } });
    const ada = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "ada-1" }, "127.0.0.1", "");
    const eve = recordLogin({ username: "eve", name: "Eve", role: "ADMIN", user_id: "eve-1" }, "127.0.0.1", "");
    const sam = recordLogin({ username: "sam", name: "Sam", role: "ADMIN", user_id: "sam-1" }, "127.0.0.1", "");
    // Ada (the window that switches) is remembered; Eve and Sam are other users on other PCs: signed out as before
    await openCompany("shop", { sessionId: ada });
    await openCompany("main", { sessionId: "" });
    assert.ok(networkSessionLive(ada));
    assert.equal(networkSessionLive(eve), null);
    assert.equal(networkSessionLive(sam), null);
    // a disabled user or a changed role at the moment of leaving is not remembered
    await booksQuery("update staff_users set is_active = false where user_id = 'ada-1'");
    await openCompany("shop", { sessionId: ada });
    await openCompany("main", { sessionId: "" });
    assert.equal(networkSessionLive(ada), null);
    await booksQuery("update staff_users set is_active = true where user_id = 'ada-1'");
    const ada2 = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "ada-1" }, "127.0.0.1", "");
    await booksQuery("update staff_users set role = 'VIEWER' where user_id = 'ada-1'");
    await openCompany("shop", { sessionId: ada2 });
    await openCompany("main", { sessionId: "" });
    assert.equal(networkSessionLive(ada2), null);
  } finally {
    resetLoginLocks();
    await closeBooks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function httpReq(method, body, headers = {}) {
  return {
    method,
    headers,
    socket: { remoteAddress: "127.0.0.1" },
    on(event, fn) {
      if (event === "data" && body !== undefined) fn(Buffer.from(JSON.stringify(body)));
      if (event === "end") fn();
    },
  };
}

function capture() {
  return { statusCode: 0, body: "", setHeader() {}, end(text) { this.body = text; } };
}

test("routes: open keeps the caller's sign-in, the list shows who is remembered, forget removes it (real HTTP handlers)", async () => {
  const root = tmpRoot();
  process.env.SJMR_HOST_OPEN_TOKEN = "host-token-fix177";
  const host = { "x-sjmr-host-token": "host-token-fix177" };
  const call = async (method, pathname, body, headers) => {
    const res = capture();
    await handleBooksRequest(httpReq(method, body, { ...host, ...headers }), res, new URL(`http://127.0.0.1${pathname}`), 8787);
    return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
  };
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Alpha')");
    await addStaff("staff-ada", "ada-1", "ada");
    await closeBooks();
    await initBooks(root);
    const reg = readCompanyRegistry(root);
    reg.companies.push({ id: "shop", name: "Shop", path: "books/companies/shop/pgdata", country: "AE", createdAt: "2026-10-05T00:00:00.000Z" });
    fs.mkdirSync(path.join(root, "books", "companies", "shop", "pgdata"), { recursive: true });
    fs.writeFileSync(path.join(root, "books", "companies.json"), JSON.stringify(reg, null, 2));

    // the setting travels through the same route the Network screen uses
    const before = await call("GET", "/__desktop/companies", undefined, {});
    assert.equal(before.status, 200); // the main PC window is trusted by its host token
    assert.deepEqual(before.json.parked, {});
    assert.deepEqual(before.json.remember, { enabled: false, hours: 12 });
    const sidA = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "ada-1" }, "127.0.0.1", "");
    const turnOn = await call("POST", "/__desktop/lan-toggle", { rememberSignInEnabled: true, rememberSignInHours: 6 }, { "x-sjmr-net-session": sidA });
    assert.equal(turnOn.status, 200, JSON.stringify(turnOn.json));
    assert.deepEqual(turnOn.json.rememberSignIn, { enabled: true, hours: 6 });
    const bad = await call("POST", "/__desktop/lan-toggle", { rememberSignInHours: 13 }, { "x-sjmr-net-session": sidA });
    assert.equal(bad.status, 400);

    const opened = await call("POST", "/__desktop/companies/open", { id: "shop" }, { "x-sjmr-net-session": sidA });
    assert.equal(opened.status, 200, JSON.stringify(opened.json));
    await addStaff("staff-bob", "bob-1", "bob");
    const sidB = recordLogin({ username: "bob", name: "Bob", role: "ADMIN", user_id: "bob-1" }, "127.0.0.1", "");
    const list = await call("GET", "/__desktop/companies", undefined, { "x-sjmr-net-session": sidB });
    assert.equal(list.status, 200);
    assert.deepEqual(list.json.remember, { enabled: true, hours: 6 });
    assert.deepEqual(list.json.parked.main.users, ["Ada"]);
    assert.equal(JSON.stringify(list.json).includes(sidA), false);

    // the list tells the main PC window who else is signed in (not the caller), for the warning before a switch
    const eveSid = recordLogin({ username: "eve", name: "Eve", role: "ADMIN", user_id: "eve-1" }, "192.168.1.9", "pc-eve-device-id-0001");
    const withOthers = await call("GET", "/__desktop/companies", undefined, { "x-sjmr-net-session": sidB });
    assert.deepEqual(withOthers.json.others.map((o) => o.name).sort(), ["Eve"]);
    recordLogout(eveSid, "192.168.1.9");
    const noOthers = await call("GET", "/__desktop/companies", undefined, { "x-sjmr-net-session": sidB });
    assert.deepEqual(noOthers.json.others, []);

    // forget removes it: coming back signs nobody in
    const forgot = await call("POST", "/__desktop/companies/forget", { id: "main" }, { "x-sjmr-net-session": sidB });
    assert.equal(forgot.status, 200);
    const gone = await call("GET", "/__desktop/companies", undefined, { "x-sjmr-net-session": sidB });
    assert.deepEqual(gone.json.parked, {});
    await call("POST", "/__desktop/companies/open", { id: "main" }, { "x-sjmr-net-session": sidB });
    assert.equal(networkSessionLive(sidA), null);

    // a non-admin cannot forget or open
    const viewerSid = recordLogin({ username: "vic", name: "Vic", role: "VIEWER", user_id: "vic-1" }, "127.0.0.1", "");
    const denied = await call("POST", "/__desktop/companies/forget", { id: "shop" }, { "x-sjmr-net-session": viewerSid });
    assert.equal(denied.status, 403);

    // park again and use the heartbeat the login page uses to confirm the remembered sign-in
    const sidA2 = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "ada-1" }, "127.0.0.1", "");
    await call("POST", "/__desktop/companies/open", { id: "shop" }, { "x-sjmr-net-session": sidA2 });
    const sidB2 = recordLogin({ username: "bob", name: "Bob", role: "ADMIN", user_id: "bob-1" }, "127.0.0.1", "");
    await call("POST", "/__desktop/companies/open", { id: "main" }, { "x-sjmr-net-session": sidB2 });
    const beat = await call("POST", "/__desktop/heartbeat", { sessionId: sidA2 }, {});
    assert.equal(beat.json.ok, true);
    assert.equal(beat.json.companyChanged, false);
    const strangerBeat = await call("POST", "/__desktop/heartbeat", { sessionId: sidB2 }, {});
    assert.equal(strangerBeat.json.signedOut, true);

    // turning the switch off drops everything parked
    await call("POST", "/__desktop/companies/open", { id: "shop" }, { "x-sjmr-net-session": sidA2 });
    const offAgain = await call("POST", "/__desktop/lan-toggle", { rememberSignInEnabled: false }, { "x-sjmr-net-session": recordLogin({ username: "bob", name: "Bob", role: "ADMIN", user_id: "bob-1" }, "127.0.0.1", "") });
    assert.equal(offAgain.status, 200);
    await call("POST", "/__desktop/companies/open", { id: "main" }, { "x-sjmr-net-session": recordLogin({ username: "bob", name: "Bob", role: "ADMIN", user_id: "bob-1" }, "127.0.0.1", "") });
    assert.equal(networkSessionLive(sidA2), null);
  } finally {
    delete process.env.SJMR_HOST_OPEN_TOKEN;
    resetLoginLocks();
    await closeBooks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("wiring: the route list, the Network switch and the installer file list", () => {
  const books = fs.readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  assert.match(books, /\/__desktop\/companies\/forget/);
  assert.match(books, /parked: remember\.enabled \? parkedSignIns\.summary/);
  assert.match(books, /rememberSignInEnabled/);
  assert.match(books, /parkedSignIns\.forget\(id\)/);
  const pack = fs.readFileSync(new URL("../scripts/pack-windows.mjs", import.meta.url), "utf8");
  assert.equal((pack.match(/"sign-in-memory\.mjs"/g) || []).length, 2);
});

test('remembered cards and restored sessions obey the shorter automatic sign-out expiry', () => {
  const store = createParkStore(), now = Date.now();
  const rows = [staff('u1')], sessions = { s1: session('u1', 'Ada', { lastSeen: new Date(now).toISOString() }) };
  store.park('A', sessions, rows, now, () => true);
  assert.equal(store.summary(12, now + 30 * 60000, HOUR).A.until, new Date(now + HOUR).toISOString());
  assert.deepEqual(store.summary(12, now + 2 * HOUR, HOUR), {});
  store.park('A', sessions, rows, now, () => true);
  assert.deepEqual(store.take('A', rows, 12, now + 2 * HOUR, HOUR), {});
  store.park('A', sessions, rows, now, () => true);
  assert.ok(store.take('A', rows, 12, now + 2 * HOUR, Infinity).s1, 'disabling auto sign-out retains the chosen remember duration');
});

test('reopening the active company preserves sessions and every table', async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings(id,company_name) values('company','Same company')");
    await addStaff('same-admin', 'same-user', 'same');
    await closeBooks(); await initBooks(root);
    writeLanSettings({ rememberSignIn: { enabled: true, hours: 12 } });
    const sid = recordLogin({ username:'same', name:'Same', role:'ADMIN', user_id:'same-user' }, '127.0.0.1', '');
    const before = await booksFingerprint();
    await Promise.all([openCompany('main',{sessionId:sid}),openCompany('main',{sessionId:sid})]);
    assert.ok(networkSessionLive(sid), 'duplicate Open must not revoke the active session');
    assert.deepEqual(await booksFingerprint(), before);
  } finally { resetLoginLocks(); await closeBooks(); fs.rmSync(root,{recursive:true,force:true}); }
});
