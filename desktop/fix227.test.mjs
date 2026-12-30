// Fix 227: signing out of one company no longer throws away the remembered sign-ins of the others, and the main PC can sign out
// of the open company and open another one in one step (real books, real HTTP handlers).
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
  networkSessionLive,
  readCompanyRegistry,
  recordLogin,
  resetLoginLocks,
  writeLanSettings,
} from "./books-server.mjs";

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");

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

async function addStaff(id, userId, username, role = "ADMIN") {
  await booksQuery(
    `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash)
     values ($1, $2, $3, $4, $5, '{}', true, 'plain$same')`,
    [id, userId, username, username[0].toUpperCase() + username.slice(1), role],
  );
}

test("sign out and open: the left company's sign-in ends and is not remembered, every other company keeps its own", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-f227-"));
  fs.mkdirSync(path.join(root, "books"), { recursive: true });
  fs.writeFileSync(path.join(root, "books", "server-functions.json"), '{"mode":"off"}\n');
  process.env.SJMR_HOST_OPEN_TOKEN = "host-token-fix227";
  const host = { "x-sjmr-host-token": "host-token-fix227" };
  const call = async (method, pathname, body, headers) => {
    const res = capture();
    await handleBooksRequest(httpReq(method, body, { ...host, ...headers }), res, new URL(`http://127.0.0.1${pathname}`), 8787);
    return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
  };
  const login = (user, id, role = "ADMIN") => recordLogin({ username: user, name: user[0].toUpperCase() + user.slice(1), role, user_id: id }, "127.0.0.1", "");
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Alpha')");
    await addStaff("staff-ada", "ada-1", "ada");
    await closeBooks();
    await initBooks(root);
    const reg = readCompanyRegistry(root);
    for (const id of ["shop", "third"]) {
      reg.companies.push({ id, name: id === "shop" ? "Shop" : "Third", path: `books/companies/${id}/pgdata`, country: "AE", createdAt: "2026-10-05T00:00:00.000Z" });
      fs.mkdirSync(path.join(root, "books", "companies", id, "pgdata"), { recursive: true });
    }
    fs.writeFileSync(path.join(root, "books", "companies.json"), JSON.stringify(reg, null, 2));
    writeLanSettings({ enabled: true, rememberSignIn: { enabled: true, hours: 12 } });

    // A (ada) -> B (bob) -> C (cat): A and B are remembered
    const sidA = login("ada", "ada-1");
    assert.equal((await call("POST", "/__desktop/companies/open", { id: "shop" }, { "x-sjmr-net-session": sidA })).status, 200);
    await addStaff("staff-bob", "bob-1", "bob");
    const sidB = login("bob", "bob-1");
    assert.equal((await call("POST", "/__desktop/companies/open", { id: "third" }, { "x-sjmr-net-session": sidB })).status, 200);
    await addStaff("staff-cat", "cat-1", "cat");
    const sidC = login("cat", "cat-1");
    const before = await call("GET", "/__desktop/companies", undefined, { "x-sjmr-net-session": sidC });
    assert.deepEqual(Object.keys(before.json.parked).sort(), ["main", "shop"]);

    // a failed open ends nothing: the company is unknown, C's sign-in is still live
    const failed = await call("POST", "/__desktop/companies/open", { id: "nowhere", signOutCurrent: true }, { "x-sjmr-net-session": sidC });
    assert.equal(failed.status, 500);
    assert.ok(networkSessionLive(sidC), "a refused open must not sign the user out");

    // a non-admin cannot use it
    await addStaff("staff-vic", "vic-1", "vic", "VIEWER");
    const sidV = login("vic", "vic-1", "VIEWER");
    const denied = await call("POST", "/__desktop/companies/open", { id: "main", signOutCurrent: true }, { "x-sjmr-net-session": sidV });
    assert.equal(denied.status, 403);
    assert.ok(networkSessionLive(sidV), "a refused request changes no sign-in");

    // C -> A with sign out: A's own sign-in is live again with no login, C's ended, C is NOT remembered, B still is
    const out = await call("POST", "/__desktop/companies/open", { id: "main", signOutCurrent: true }, { "x-sjmr-net-session": sidC });
    assert.equal(out.status, 200, JSON.stringify(out.json));
    assert.ok(networkSessionLive(sidA), "A's remembered sign-in is back");
    assert.equal(networkSessionLive(sidC), null, "C's sign-in ended");
    const after = await call("GET", "/__desktop/companies", undefined, { "x-sjmr-net-session": sidA });
    assert.deepEqual(Object.keys(after.json.parked).sort(), ["shop"], "B keeps its sign-in; C was not remembered");
    assert.deepEqual(after.json.parked.shop.users, ["Bob"]);

    // going on to B still gives B its own sign-in back
    const toB = await call("POST", "/__desktop/companies/open", { id: "shop", signOutCurrent: true }, { "x-sjmr-net-session": sidA });
    assert.equal(toB.status, 200);
    assert.ok(networkSessionLive(sidB), "B's remembered sign-in is back");
    assert.equal(networkSessionLive(sidA), null);

    // "Sign out of ALL" is still there and forgets everything
    const forgot = await call("POST", "/__desktop/companies/forget", { all: true }, { "x-sjmr-net-session": sidB });
    assert.equal(forgot.status, 200);
    const none = await call("GET", "/__desktop/companies", undefined, { "x-sjmr-net-session": sidB });
    assert.deepEqual(none.json.parked, {});
  } finally {
    resetLoginLocks();
    await closeBooks();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("wiring: Sign out leaves the other companies' sign-ins alone, the dialog shows the companies, the sign-in screen shows company cards", () => {
  const shell = read("../src/components/app-shell.tsx");
  const button = shell.slice(shell.indexOf("function BooksUserButton"), shell.indexOf("function noteForcedSignOut"));
  assert.match(button, /const endSignIn = async \(all: boolean\)/);
  assert.match(button, /if \(all\) \{[\s\S]{0,400}forgetAllRemembered\(\);[\s\S]{0,300}forget", \{ all: true \}/, "only Sign out of ALL forgets the others");
  assert.doesNotMatch(button.replace(/if \(all\) \{[\s\S]*?\n {4}\}\n/, ""), /forgetAllRemembered|forget", \{ all: true/);
  assert.match(button, /signOutCurrent: true/);
  assert.match(button, /canSwitch/);
  assert.match(shell, /canSwitch=\{!childWindow && Boolean\(officeLicense\(\)\)/);
  const dialog = read("../src/components/sign-out-chooser.tsx");
  assert.match(dialog, /Your other companies stay signed in/);
  assert.match(dialog, /Sign out of ALL companies/);
  assert.match(dialog, /Just sign out of/);
  assert.match(dialog, /createPortal\(dialog, document\.body\)/, "the dialog lives on the page body: the blurred top bar traps fixed children");
  const login = read("../src/components/login-form.tsx");
  assert.match(login, /Choose a company/);
  assert.match(login, /data-company-cards/);
  assert.match(login, /submitSwitch\(row\.id\)/);
  const server = read("./books-server.mjs");
  assert.match(server, /body\.signOutCurrent === true/);
  assert.match(server, /!opts\.noPark/);
  assert.match(server, /if \(leaving\) recordLogout\(leaving, clientIp\(req\)\)/);
});
