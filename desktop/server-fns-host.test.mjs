// Fix 117: the main PC runs books actions itself. Real books server, real bundle, real handlers.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createDemoCompany, closeBooks, booksQuery, handleBooksRequest, initBooks, networkSessionLive, recordLogin, rememberLicense } from "./books-server.mjs";
import { readMode, writeMode, switchPath } from "./server-fns-host.mjs";
import { handleSuperAdminSecurityHttp, hashSecret } from "./superadmin-security-store.mjs";
import { READ_NAMES, SERVER_SIDE_BY_MODE, SERVER_SIDE_NAMES, WRITE_NAMES } from "./server-fns-manifest.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");
const HOST_TOKEN = "host-token-test";

function captureRes() {
  return { statusCode: 0, body: "", setHeader() {}, end(text) { this.body = String(text || ""); } };
}

function jsonReq(body, headers = {}, ip = "127.0.0.1", method = "POST") {
  return {
    method,
    headers,
    socket: { remoteAddress: ip },
    on(event, fn) {
      if (event === "data" && method === "POST") fn(Buffer.from(JSON.stringify(body)));
      if (event === "end") fn();
    },
  };
}

let booksRoot = "";
const windowSessions = new Map();

/** The main PC window signs in like everyone else: turn the old "host token + user id" shorthand into that window's real sign-in. */
async function windowSignIn(userId) {
  const key = `${booksRoot}:${userId}`;
  const cached = windowSessions.get(key);
  if (cached && (cached["x-sjmr-superadmin-session"] || networkSessionLive(cached["x-sjmr-net-session"]))) return cached;
  let headers;
  if (userId === "superadmin-local") {
    const ctx = { root: booksRoot, method: "POST", loopback: true, strictLoopback: true };
    await handleSuperAdminSecurityHttp({ ...ctx, body: { action: "ensure" } });
    const recordPath = path.join(booksRoot, "books", "superadmin-security.json");
    const record = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    if (!record.passwordHash || record.installPwPending) {
      record.passwordHash = hashSecret("test-window-pass-1");
      record.installPwPending = false;
      fs.writeFileSync(recordPath, JSON.stringify(record));
    }
    const login = await handleSuperAdminSecurityHttp({ ...ctx, body: { action: "login", password: "test-window-pass-1" } });
    headers = login.status === 200 ? { "x-sjmr-superadmin-session": login.body.sessionId } : {};
  } else {
    const rows = await booksQuery("select user_id, username, name, role from staff_users where user_id = $1 limit 1", [userId]);
    const row = rows[0];
    const id = row ? recordLogin({ username: row.username, name: row.name, role: row.role, user_id: row.user_id }, "127.0.0.1", "") : "";
    headers = id ? { "x-sjmr-net-session": id } : {};
  }
  windowSessions.set(key, headers);
  return headers;
}

async function call(pathname, body, headers, ip, method = "POST") {
  const plainWindow = headers && headers["x-sjmr-host-token"] && !headers["x-sjmr-net-session"] && !headers["x-sjmr-superadmin-session"] && !headers["x-test-raw"];
  if (plainWindow && body && typeof body.userId === "string" && body.userId && (ip === undefined || ip === "127.0.0.1")) {
    headers = { ...headers, ...(await windowSignIn(body.userId)) };
  }
  if (headers && headers["x-test-raw"]) {
    headers = { ...headers };
    delete headers["x-test-raw"];
  }
  const res = captureRes();
  await handleBooksRequest(jsonReq(body, headers, ip, method), res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
}

let bundleDir = "";
async function buildBundle() {
  if (bundleDir) return bundleDir;
  const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fns-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fns-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    windowSessions.clear();
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    for (const [id, user, name, role] of [
      ["s-admin", "admin", "Admin", "ADMIN"],
      ["s-view", "viewer", "Viewer", "VIEWER"],
    ]) {
      await booksQuery(
        `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash)
         values ($1,$2,$3,$4,$5,$6,true,$7)`,
        [id, `user-${user}`, user, name, role, "{}", "plain$x"],
      );
    }
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C-1', 'Alpha Trading')");
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const trusted = { "x-sjmr-host-token": HOST_TOKEN };

test("no switch file means every listed action runs on the main PC (Fix 119); a file that says off, or a damaged file, is off", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fns-switch-"));
  try {
    assert.equal(readMode(root), "all");
    writeMode(root, "off");
    assert.equal(readMode(root), "off");
    writeMode(root, "on");
    assert.equal(readMode(root), "on");
    fs.writeFileSync(switchPath(root), "{broken");
    assert.equal(readMode(root), "off");
    writeMode(root, "nonsense");
    assert.equal(readMode(root), "off");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the manifest lists reading actions and writing actions apart, and every name exists in the built bundle", async () => {
  const dir = await buildBundle();
  const mod = await import(pathToFileURL(path.join(dir, "server-fns", "server-fns.mjs")).href);
  const table = new Map(mod.listServerFns().map((f) => [f.name, f.method]));
  assert.equal(new Set(SERVER_SIDE_NAMES).size, SERVER_SIDE_NAMES.length, "no name twice");
  for (const name of READ_NAMES) assert.equal(table.get(name), "GET", `${name} is a reading action`);
  for (const name of WRITE_NAMES) assert.equal(table.get(name), "POST", `${name} is a writing action`);
  assert.deepEqual(SERVER_SIDE_BY_MODE.on, READ_NAMES);
  assert.deepEqual(SERVER_SIDE_BY_MODE.all, [...READ_NAMES, ...WRITE_NAMES]);
  const left = [...table].filter(([name]) => !SERVER_SIDE_NAMES.includes(name)).map(([name]) => name).sort();
  // The rest includes window actions and internal actions of the main PC. The webhook worker runs its own POST action
  // through the internal host path. It never appears in the window manifest.
  assert.equal(table.get("einvoice-inbox.fetchWafeqNotification"), "POST");
  assert.deepEqual(left, [
    "books-admin.booksReady",
    "books-sync.syncExportForPeer",
    "einvoice-inbox.fetchWafeqNotification",
    "ledger.listBehalfUsers",
  ]);
  // No hand-written total: the manifest names plus the explicit list above must be every function, so a new action cannot be left out,
  // and two branches that each add actions no longer collide on a number.
  assert.equal(table.size, SERVER_SIDE_NAMES.length + left.length, "every function is classified by the manifest or the explicit list");
});

test("with the switch off the main PC runs nothing and says so", async () => {
  await withBooks(async (root) => {
    writeMode(root, "off");
    const status = await call("/__desktop/fn-status", {}, {}, "127.0.0.1", "GET");
    assert.deepEqual(status.json, { mode: "off", names: [], closed: true });
    const out = await call("/__desktop/fn", { name: "masters.listCustomers", method: "GET", data: null, userId: "user-admin" }, trusted);
    assert.equal(out.status, 503);
    assert.equal(out.json.code, "off");
  });
});

test("with the switch on, the main PC window gets the result of the action", async () => {
  await withBooks(async (root) => {
    writeMode(root, "on");
    const status = await call("/__desktop/fn-status", {}, {}, "127.0.0.1", "GET");
    assert.equal(status.json.mode, "on");
    assert.ok(status.json.names.includes("masters.listCustomers"));
    assert.equal(status.json.names.length, READ_NAMES.length, "mode on = the reading actions only");
    assert.ok(!status.json.names.includes("masters.saveCustomer"));
    const out = await call("/__desktop/fn", { name: "masters.listCustomers", method: "GET", data: null, userId: "user-admin" }, trusted);
    assert.equal(out.status, 200, JSON.stringify(out.json));
    assert.equal(out.json.ok, true);
    const rows = out.json.value.rows ?? out.json.value;
    assert.match(JSON.stringify(rows), /Alpha Trading/);
  });
});

test("nobody gets an answer without a session or the main PC token", async () => {
  await withBooks(async (root) => {
    writeMode(root, "on");
    const none = await call("/__desktop/fn", { name: "masters.listCustomers", method: "GET", data: null, userId: "user-admin" }, {}, "192.168.1.20");
    assert.equal(none.status, 401);
    const stale = await call("/__desktop/fn", { name: "masters.listCustomers", method: "GET", data: null, userId: "user-admin" }, { "x-sjmr-net-session": "not-a-session" }, "192.168.1.20");
    assert.equal(stale.status, 401);
  });
});

test("a staff session is the user it belongs to, whatever user id the request names", async () => {
  await withBooks(async (root) => {
    writeMode(root, "on");
    const viewer = recordLogin({ username: "viewer", name: "Viewer", role: "VIEWER", user_id: "user-viewer" }, "192.168.1.20", "");
    const admin = recordLogin({ username: "admin", name: "Admin", role: "ADMIN", user_id: "user-admin" }, "192.168.1.21", "");
    assert.ok(viewer && admin);
    // the Developer-only action: SuperAdmin id in the body does not make a viewer SuperAdmin
    const forged = await call(
      "/__desktop/fn",
      { name: "masters.listDeveloperErrors", method: "GET", data: null, userId: "superadmin-local" },
      { "x-sjmr-net-session": viewer },
      "192.168.1.20",
    );
    assert.notEqual(forged.status, 200, JSON.stringify(forged.json));
    // Community Edition has no Developer actions, so the name is refused as unknown
    assert.match(String(forged.json.error), /permission|Not allowed|only|Unknown books action/i);
    // who am I: the answer follows the session, never the user id written in the request
    const asViewer = await call("/__desktop/fn", { name: "masters.getMe", method: "GET", data: null, userId: "user-admin" }, { "x-sjmr-net-session": viewer }, "192.168.1.20");
    assert.equal(asViewer.status, 200, JSON.stringify(asViewer.json));
    assert.equal(asViewer.json.value.staff.username, "viewer");
    assert.equal(asViewer.json.value.staff.role, "VIEWER");
    const asAdmin = await call("/__desktop/fn", { name: "masters.getMe", method: "GET", data: null, userId: "user-viewer" }, { "x-sjmr-net-session": admin }, "192.168.1.21");
    assert.equal(asAdmin.json.value.staff.username, "admin");
    assert.equal(asAdmin.json.value.staff.role, "ADMIN");
    // no secret columns reach a staff window
    const staff = await call("/__desktop/fn", { name: "masters.listStaff", method: "GET", data: null, userId: "user-viewer" }, { "x-sjmr-net-session": admin }, "192.168.1.21");
    assert.doesNotMatch(JSON.stringify(staff.json), /plain\$x|password_hash/);
    // the main PC window is the user its own sign-in belongs to
    const own = await call("/__desktop/fn", { name: "masters.getMe", method: "GET", data: null, userId: "user-viewer" }, trusted);
    assert.equal(own.json.value.staff.username, "viewer");
    // security fix: the host token alone does not let the window pick a user
    const bare = await call("/__desktop/fn", { name: "masters.getMe", method: "GET", data: null, userId: "user-admin" }, { ...trusted, "x-test-raw": "1" });
    assert.equal(bare.status, 401, JSON.stringify(bare.json));
    const forgedDev = await call("/__desktop/fn", { name: "masters.listDeveloperErrors", method: "GET", data: null, userId: "superadmin-local" }, { ...trusted, "x-test-raw": "1" });
    assert.equal(forgedDev.status, 401, JSON.stringify(forgedDev.json));
    // a main PC window signed in as viewer stays viewer whatever user id the body names
    const mainViewer = recordLogin({ username: "viewer", name: "Viewer", role: "VIEWER", user_id: "user-viewer" }, "127.0.0.1", "");
    const asAdminId = await call("/__desktop/fn", { name: "masters.getMe", method: "GET", data: null, userId: "user-admin" }, { ...trusted, "x-sjmr-net-session": mainViewer });
    assert.equal(asAdminId.json.value.staff.username, "viewer");
    const asDevId = await call("/__desktop/fn", { name: "masters.listDeveloperErrors", method: "GET", data: null, userId: "superadmin-local" }, { ...trusted, "x-sjmr-net-session": mainViewer });
    assert.notEqual(asDevId.status, 200, JSON.stringify(asDevId.json));
  });
});

test("an action that is not in the list is refused, a writing action waits for the writing switch, and a wrong method is refused", async () => {
  await withBooks(async (root) => {
    writeMode(root, "on");
    // listed, but only for the switch value "all": the window runs it itself, as before
    const early = await call("/__desktop/fn", { name: "masters.saveCustomer", method: "POST", data: { name: "Early" }, userId: "user-admin" }, trusted);
    assert.equal(early.status, 503);
    assert.equal(early.json.code, "off");
    assert.equal((await booksQuery("select count(*)::int n from customers where name = 'Early'"))[0].n, 0);
    // not listed at all (still in the window): unknown
    const none = await call("/__desktop/fn", { name: "cwv-import.cwvCommit", method: "POST", data: {}, userId: "user-admin" }, trusted);
    assert.equal(none.status, 404);
    assert.equal(none.json.code, "unknown-fn");
    const wrong = await call("/__desktop/fn", { name: "masters.listCustomers", method: "POST", data: null, userId: "user-admin" }, trusted);
    assert.equal(wrong.status, 404);
    writeMode(root, "all");
    const wrongAll = await call("/__desktop/fn", { name: "masters.saveCustomer", method: "GET", data: { name: "X" }, userId: "user-admin" }, trusted);
    assert.equal(wrongAll.status, 404, "a save is not a read");
  });
});

test("with the switch on 'all', saves run on the main PC as the user they belong to, are logged, and a viewer cannot save", async () => {
  await withBooks(async (root) => {
    writeMode(root, "all");
    const status = await call("/__desktop/fn-status", {}, {}, "127.0.0.1", "GET");
    assert.equal(status.json.mode, "all");
    assert.equal(status.json.names.length, SERVER_SIDE_NAMES.length);
    const admin = recordLogin({ username: "admin", name: "Admin", role: "ADMIN", user_id: "user-admin" }, "192.168.1.21", "");
    const viewer = recordLogin({ username: "viewer", name: "Viewer", role: "VIEWER", user_id: "user-viewer" }, "192.168.1.20", "");
    const saved = await call("/__desktop/fn", { name: "masters.saveCustomer", method: "POST", data: { name: "Beta Trading", phone: "050" }, userId: "user-viewer" }, { "x-sjmr-net-session": admin }, "192.168.1.21");
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    const rows = await booksQuery("select id, name, customer_code from customers where name = 'Beta Trading'");
    assert.equal(rows.length, 1);
    // the audit trail names the session's user, not the user id written in the request
    const audit = await booksQuery("select user_name, action from audit_logs order by created_at desc limit 3");
    assert.ok(audit.some((a) => a.user_name === "Admin"), JSON.stringify(audit));
    // the staff write log has the statements of this save
    let log = "";
    for (let i = 0; i < 40 && !/insert into customers/i.test(log); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50)); // the log is appended without waiting
      try {
        log = fs.readFileSync(path.join(root, "books", "sql-write-log.jsonl"), "utf8");
      } catch {
        log = "";
      }
    }
    assert.match(log, /insert into customers/i);
    assert.match(log, /"user":"admin"/);
    // a viewer cannot save, whatever user id the request names
    const refused = await call("/__desktop/fn", { name: "masters.saveCustomer", method: "POST", data: { name: "Gamma Trading" }, userId: "user-admin" }, { "x-sjmr-net-session": viewer }, "192.168.1.20");
    assert.notEqual(refused.status, 200, JSON.stringify(refused.json));
    assert.match(String(refused.json.error), /permission/i);
    assert.equal((await booksQuery("select count(*)::int n from customers where name = 'Gamma Trading'"))[0].n, 0);
    // a save that fails leaves nothing behind
    const dup = await call("/__desktop/fn", { name: "masters.saveCustomer", method: "POST", data: { name: "" }, userId: "user-admin" }, { "x-sjmr-net-session": admin }, "192.168.1.21");
    assert.equal(dup.status, 400);
    assert.match(String(dup.json.error), /Name is required/);
  });
});

test("a read-only licence refuses a save on the main PC with the licence message", async () => {
  await withBooks(async (root) => {
    writeMode(root, "all");
    rememberLicense({ state: "expired", canPost: false, maxClients: 5, maxCompanies: 5, modules: null });
    const out = await call("/__desktop/fn", { name: "masters.saveCustomer", method: "POST", data: { name: "No Licence Co" }, userId: "user-admin" }, trusted);
    assert.notEqual(out.status, 200, JSON.stringify(out.json));
    assert.match(String(out.json.error), /Licence required/i);
    assert.equal((await booksQuery("select count(*)::int n from customers where name = 'No Licence Co'"))[0].n, 0);
  });
});

test("a read-only licence still lets reading actions run, and each call has its own session", async () => {
  await withBooks(async (root) => {
    writeMode(root, "on");
    rememberLicense({ state: "expired", canPost: false, maxClients: 5, maxCompanies: 5, modules: null });
    const out = await call("/__desktop/fn", { name: "masters.listCustomers", method: "GET", data: null, userId: "user-admin" }, trusted);
    assert.equal(out.status, 200, JSON.stringify(out.json));
    const both = await Promise.all([1, 2, 3].map(() => call("/__desktop/fn", { name: "masters.listCustomers", method: "GET", data: null, userId: "user-admin" }, trusted)));
    for (const one of both) assert.equal(one.status, 200);
  });
});

test("the Developer switch route is for the SuperAdmin window only", async () => {
  await withBooks(async (root) => {
    writeMode(root, "off");
    const staff = recordLogin({ username: "admin", name: "Admin", role: "ADMIN", user_id: "user-admin" }, "192.168.1.21", "");
    const asStaff = await call("/__desktop/fn-mode", { mode: "on" }, { "x-sjmr-net-session": staff }, "192.168.1.21");
    assert.equal(asStaff.status, 403);
    assert.equal(readMode(root), "off", "a staff login cannot turn it on");
    const noToken = await call("/__desktop/fn-mode", { mode: "on" }, {});
    assert.equal(noToken.status, 403);
    assert.equal(readMode(root), "off");
  });
});

const asAdmin = (admin) => ({ "x-sjmr-net-session": admin });
const fn = (name, data, headers, ip, big = false, method = "") =>
  call(big ? "/__desktop/fn-big" : "/__desktop/fn", { name, method: method || "POST", data, userId: "user-admin" }, headers, ip);

test("books-admin: counts, backup export and restore on the main PC, and what each role may do", async () => {
  await withBooks(async (root) => {
    writeMode(root, "all");
    const admin = recordLogin({ username: "admin", name: "Admin", role: "ADMIN", user_id: "user-admin" }, "192.168.1.21", "");
    const viewer = recordLogin({ username: "viewer", name: "Viewer", role: "VIEWER", user_id: "user-viewer" }, "192.168.1.20", "");
    const A = asAdmin(admin);
    const stats = await fn("books-admin.booksStats", null, A, "192.168.1.21", false, "GET");
    assert.equal(stats.status, 200, JSON.stringify(stats.json));
    assert.equal(stats.json.value.customers, 1);
    const who = await fn("books-admin.booksIdentity", null, A, "192.168.1.21", false, "GET");
    assert.deepEqual(who.json.value, { name: "Test Co", hasData: true });
    const country = await fn("books-admin.booksCountry", null, A, "192.168.1.21", false, "GET");
    assert.equal(country.status, 200);
    assert.ok(country.json.value.code && country.json.value.regime);
    const chequeDesign = JSON.stringify({ version: 1, revision: 7, layouts: { TEST: { id: "TEST", fields: { mmPayee: { left_mm: 32, top_mm: 26.6 } } } }, banks: {} });
    await booksQuery("insert into cheque_writer_settings(id,config) values('designs',$1)", [chequeDesign]);
    // export: a staff PC needs Backup > Add; this PC's own window makes the automatic copies for whoever is signed in
    const exported = await fn("books-admin.booksExport", { companyId: "main" }, A, "192.168.1.21", false, "GET");
    assert.equal(exported.status, 200, JSON.stringify(exported.json).slice(0, 300));
    const file = exported.json.value;
    assert.equal(file.tables.settings[0].bill_scan_templates,"[]","company backups include the additive template setting");
    assert.equal(file.tables.cheque_writer_settings[0].config, chequeDesign, "backup retains exact bank design/calibration JSON");
    assert.ok(file.tables.customers.some((c) => c.name === "Alpha Trading"));
    assert.equal(file.company_id, "main");
    const noExport = await fn("books-admin.booksExport", {}, { "x-sjmr-net-session": viewer }, "192.168.1.20", false, "GET");
    assert.notEqual(noExport.status, 200);
    assert.match(String(noExport.json.error), /permission/i);
    const ownWindow = await call("/__desktop/fn", { name: "books-admin.booksExport", method: "GET", data: {}, userId: "user-viewer" }, trusted, "127.0.0.1");
    assert.equal(ownWindow.status, 200, "the main PC window exports for any signed-in user (daily copy)");
    assert.ok(ownWindow.json.value.tables.customers.length >= 1);
    // restore: only an administrator
    await booksQuery("insert into customers (id, customer_code, name) values ('c2', 'C-2', 'After Export Co')");
    const noRestore = await fn("books-admin.booksRestore", { file }, { "x-sjmr-net-session": viewer }, "192.168.1.20", true);
    assert.notEqual(noRestore.status, 200);
    assert.match(String(noRestore.json.error), /administrator|permission/i);
    assert.equal((await booksQuery("select count(*)::int n from customers"))[0].n, 2, "a refused restore changes nothing");
    // a backup of another country is refused before anything is touched
    const foreign = { ...file, country_code: "IN", tax_regime: "IN" };
    const wrongCountry = await fn("books-admin.booksRestore", { file: foreign }, A, "192.168.1.21", true);
    assert.notEqual(wrongCountry.status, 200);
    assert.match(String(wrongCountry.json.error), /country/i);
    assert.equal((await booksQuery("select count(*)::int n from customers"))[0].n, 2);
    await booksQuery("update cheque_writer_settings set config='{}' where id='designs'");
    const restored = await fn("books-admin.booksRestore", { file }, A, "192.168.1.21", true);
    assert.equal(restored.status, 200, JSON.stringify(restored.json).slice(0, 400));
    assert.equal((await booksQuery("select config from cheque_writer_settings where id='designs'"))[0].config, chequeDesign, "restore brings back the original cheque settings");
    const names = (await booksQuery("select name from customers order by name")).map((r) => r.name);
    assert.deepEqual(names, ["Alpha Trading"], "the restore brought back the exported books");
    // the books are usable after a restore (the main PC made them ready again)
    const again = await fn("books-admin.booksStats", null, A, "192.168.1.21", false, "GET");
    assert.equal(again.status, 200);
  });
});

test("books-admin: a new user needs an administrator, a free username and an assignable role", async () => {
  await withBooks(async (root) => {
    writeMode(root, "all");
    const admin = recordLogin({ username: "admin", name: "Admin", role: "ADMIN", user_id: "user-admin" }, "192.168.1.21", "");
    const viewer = recordLogin({ username: "viewer", name: "Viewer", role: "VIEWER", user_id: "user-viewer" }, "192.168.1.20", "");
    const A = asAdmin(admin);
    const made = await fn("books-admin.createStaffUser", { name: "Newbie", username: "Newbie", password: "secret1", role: "SALES" }, A, "192.168.1.21");
    assert.equal(made.status, 200, JSON.stringify(made.json));
    const row = (await booksQuery("select username, role, password_hash, is_active from staff_users where username = 'newbie'"))[0];
    assert.equal(row.role, "SALES");
    assert.match(row.password_hash, /^pbkdf2\$/, "the password is stored hashed");
    assert.notEqual(row.password_hash, "secret1");
    for (const [label, data, re] of [
      ["same name again", { name: "N", username: "newbie", password: "secret1", role: "SALES" }, /already exists/],
      ["SuperAdmin role", { name: "N", username: "boss", password: "secret1", role: "SUPERADMIN" }, /Invalid role/],
      ["superadmin name", { name: "N", username: "superadmin", password: "secret1", role: "SALES" }, /already exists/],
      ["short password", { name: "N", username: "short", password: "abc", role: "SALES" }, /at least 4/],
    ]) {
      const out = await fn("books-admin.createStaffUser", data, A, "192.168.1.21");
      assert.notEqual(out.status, 200, label);
      assert.match(String(out.json.error), re, label);
    }
    const byViewer = await fn("books-admin.createStaffUser", { name: "X", username: "xuser", password: "secret1", role: "SALES" }, { "x-sjmr-net-session": viewer }, "192.168.1.20");
    assert.notEqual(byViewer.status, 200);
    assert.equal((await booksQuery("select count(*)::int n from staff_users where username = 'xuser'"))[0].n, 0);
  });
});

const sqlAs = (text, headers, ip) => call("/__desktop/sql", { session: `t-${Math.random().toString(36).slice(2, 8)}`, text, params: [] }, headers, ip);

test("Fix 119: while the main PC runs every action, a staff session cannot send any SQL (reads, writes, wipes, balances, roles); the books stay as they were", async () => {
  await withBooks(async (root) => {
    writeMode(root, "all");
    const admin = recordLogin({ username: "admin", name: "Admin", role: "ADMIN", user_id: "user-admin" }, "192.168.1.21", "");
    const viewer = recordLogin({ username: "viewer", name: "Viewer", role: "VIEWER", user_id: "user-viewer" }, "192.168.1.20", "");
    const crafted = [
      "select * from customers",
      "select password_hash from staff_users",
      "update customers set balance = 999999 where id = 'c1'",
      "update customers set balance = balance + 99999",
      "delete from customers where id = 'c1'",
      "delete from invoices",
      "update staff_users set role = 'ADMIN' where username = 'viewer'",
      "insert into audit_logs (id, action) values ('x', 'FAKE')",
      "update settings set module_flags = '{}' where id = 'company'",
      "drop table customers",
      "select 1; delete from customers",
    ];
    for (const [who, session, ip] of [["admin", admin, "192.168.1.21"], ["viewer", viewer, "192.168.1.20"]]) {
      for (const text of crafted) {
        const out = await sqlAs(text, { "x-sjmr-net-session": session }, ip);
        assert.equal(out.status, 403, `${who}: ${text}`);
        assert.equal(out.json.code, "raw-sql-closed", `${who}: ${text}`);
        assert.match(String(out.json.error), /main PC runs every action/);
      }
    }
    const rows = await booksQuery("select id, name, balance from customers");
    assert.deepEqual(rows.map((r) => r.name), ["Alpha Trading"]);
    assert.ok(Number(rows[0].balance || 0) === 0, "no balance was moved");
    assert.equal((await booksQuery("select role from staff_users where username = 'viewer'"))[0].role, "VIEWER");
    // the refused writes are in the staff write log with ok:false
    await new Promise((r) => setTimeout(r, 400));
    const log = fs.readFileSync(path.join(root, "books", "sql-write-log.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(log.some((e) => e.ok === false && /balance = 999999/.test(e.sql)), "a refused write is logged");
    // a whole-books restore for a copy of an old browser books is refused as well; an action does the restore
    const imp = await call("/__desktop/import-books", { app: "x", tables: {} }, { "x-sjmr-net-session": admin }, "192.168.1.21");
    assert.equal(imp.status, 403);
    assert.equal(imp.json.code, "raw-sql-closed");
    // the actions still work for the same staff session
    const list = await call("/__desktop/fn", { name: "masters.listCustomers", method: "GET", data: null, userId: "user-admin" }, { "x-sjmr-net-session": admin }, "192.168.1.21");
    assert.equal(list.status, 200, JSON.stringify(list.json));
  });
});

test("staff SQL stays closed in legacy and damaged-switch modes while the main PC itself keeps working", async () => {
  await withBooks(async (root) => {
    const admin = recordLogin({ username: "admin", name: "Admin", role: "ADMIN", user_id: "user-admin" }, "192.168.1.21", "");
    const sales = recordLogin({ username: "sales", name: "Sales", role: "SALES", user_id: "user-sales" }, "192.168.1.22", "");
    const viewer = recordLogin({ username: "viewer", name: "Viewer", role: "VIEWER", user_id: "user-viewer" }, "192.168.1.20", "");
    writeMode(root, "all");
    const own = await sqlAs("select count(*)::int n from customers", trusted, "127.0.0.1");
    assert.equal(own.status, 200, JSON.stringify(own.json));
    assert.equal(own.json.rows[0].n, 1);
    for (const mode of ["off", "on"]) {
      writeMode(root, mode);
      for (const [session, ip] of [[admin, '192.168.1.21'], [sales, '192.168.1.22'], [viewer, '192.168.1.20']]) {
        for (const text of ['select row_to_json(s) from staff_users s', 'select * from employees', "update customers set balance=balance+100 where id='c1'", "delete from receipts where id='missing'"]) {
          const staff = await sqlAs(text, { 'x-sjmr-net-session': session }, ip);
          assert.equal(staff.status, 403, `mode ${mode}: ${JSON.stringify(staff.json)}`);
          assert.equal(staff.json.code, 'raw-sql-closed');
        }
      }
      assert.equal((await sqlAs('select 1 as n', trusted, '127.0.0.1')).status, 200);
    }
    // A damaged switch cannot reopen staff SQL.
    fs.writeFileSync(switchPath(root), "{broken");
    const damaged = await sqlAs("select 1 as n", { "x-sjmr-net-session": admin }, "192.168.1.21");
    assert.equal(damaged.status, 403);
    assert.equal(damaged.json.code, 'raw-sql-closed');
    // no session and no host token: still refused for the old reason
    writeMode(root, "all");
    const nobody = await sqlAs("select 1 as n", {}, "192.168.1.30");
    assert.equal(nobody.status, 401);
  });
});

test('missing, broken and partial action bundles never reopen staff raw SQL', async () => {
  await withBooks(async root => {
    const previous = process.env.SJMR_SERVER_FNS_DIR;
    const admin = recordLogin({ username: 'admin', name: 'Admin', role: 'ADMIN', user_id: 'user-admin' }, '192.168.1.21', '');
    try {
      writeMode(root, 'all');
      for (const variant of ['missing', 'broken', 'partial']) {
        const dir = path.join(root, variant);
        if (variant !== 'missing') {
          fs.mkdirSync(path.join(dir, 'server-fns'), { recursive: true });
          fs.writeFileSync(path.join(dir, 'server-fns', 'server-fns.mjs'), variant === 'broken' ? 'throw new Error("broken fixture")' : 'export function listServerFns(){return []}');
        }
        process.env.SJMR_SERVER_FNS_DIR = dir;
        const status = await call('/__desktop/fn-status', {}, {}, '127.0.0.1', 'GET');
        assert.equal(status.json.closed, true, variant);
        for (const text of ['select row_to_json(s) from staff_users s', "update customers set balance=balance+100 where id='c1'"]) {
          const answer = await sqlAs(text, { 'x-sjmr-net-session': admin }, '192.168.1.21');
          assert.equal(answer.status, 403, variant); assert.equal(answer.json.code, 'raw-sql-closed');
        }
      }
    } finally {
      if (previous === undefined) delete process.env.SJMR_SERVER_FNS_DIR; else process.env.SJMR_SERVER_FNS_DIR = previous;
    }
  });
});

test("Fix 119 audit: a viewer with no permissions can run no writing action on the main PC, except the few that only keep that user's own preferences", async () => {
  await withBooks(async (root) => {
    writeMode(root, "all");
    const viewer = recordLogin({ username: "viewer", name: "Viewer", role: "VIEWER", user_id: "user-viewer" }, "192.168.1.20", "");
    await booksQuery("update staff_users set permissions = '{}' where username = 'viewer'");
    const tables = (await booksQuery("select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1")).map((r) => r.table_name);
    const snapshot = async () => {
      const out = {};
      for (const t of tables) out[t] = JSON.stringify(await booksQuery(`select * from ${t} order by 1`).catch(() => []));
      return out;
    };
    // the first call after the books were opened makes them ready (default categories, units and so on): do that as the administrator first
    const admin = recordLogin({ username: "admin", name: "Admin", role: "ADMIN", user_id: "user-admin" }, "192.168.1.21", "");
    assert.equal((await fn("books-admin.booksStats", null, asAdmin(admin), "192.168.1.21", false, "GET")).status, 200);
    const before = await snapshot();
    const accepted = [];
    for (const name of WRITE_NAMES) {
      const out = await call(name === "books-admin.booksRestore" ? "/__desktop/fn-big" : "/__desktop/fn", { name, method: "POST", data: {}, userId: "user-viewer" }, { "x-sjmr-net-session": viewer }, "192.168.1.20");
      if (out.status === 200) accepted.push(name);
    }
    // what a viewer may do: keep own screen preferences and the log of a cloud copy; nothing that touches books data
    assert.deepEqual(accepted.sort(), [...VIEWER_MAY_WRITE].sort());
    const after = await snapshot();
    const changed = tables.filter((t) => before[t] !== after[t]);
    assert.deepEqual(changed.filter((t) => !PREFERENCE_TABLES.has(t)), [], "no books table was touched by a viewer");
  });
});
// Reviewed 2026-10-13: screen preferences of the user (barcode, POS, shortcuts), the developer error log, and actions that answer an empty
// request with a constant before they read anything (document number preview, WhatsApp plan / draft / queue with no document).
const VIEWER_MAY_WRITE = [
  "barcode.logBarcodePrint", "barcode.saveBarcodePrefs", "dashboard-tasks.pollDashboardAlerts", "dashboard-tasks.saveDashboardReminderPrefs", "dashboard-tasks.saveWhatsAppCardPref", "doc-numbers.previewDocumentNumbers", "pos.savePosPrefs",
  "shortcuts.resetKeyboardShortcuts", "shortcuts.saveKeyboardShortcuts", "user-signature.removeMySignature",
];
const PREFERENCE_TABLES = new Set(["settings", "keyboard_shortcuts", "developer_errors", "dashboard_preferences", "dashboard_alert_receipts"]);



test("manual journal: ten ledger lines post through the server command; unbalanced and viewer writes leave books unchanged", async () => {
  await withBooks(async () => {
    const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);
    const accounts = await run("ledger.listAccounts", { q: "" }, "user-admin", "GET");
    assert.equal(accounts.status, 200);
    await booksQuery("insert into accounts(id, code, name, type, is_active) values ('ten-expense','11005','Rent Expense','EXPENSE',true),('ten-bank','1001','Bank','ASSET',true) on conflict(code) do nothing");
    const lines = Array.from({ length: 10 }, (_, i) => ({ code: i % 2 ? "1001" : "11005", debit: i % 2 ? 0 : 100, credit: i % 2 ? 100 : 0, narration: `Ledger line ${i + 1}` }));
    const input = { date: "2026-10-24", refNo: "TEN-LEDGERS", narration: "Ten lines in one voucher", lines };
    const posted = await run("ledger.saveJournal", input);
    assert.equal(posted.json.ok, true, JSON.stringify(posted.json));
    assert.equal(posted.json.value.jvNo, "JV-0001");
    const id = posted.json.value.id;
    const detail = await run("ledger.getJournal", { id }, "user-admin", "GET");
    assert.equal(detail.json.value.lines.length, 10);
    assert.equal(detail.json.value.lines.reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0), 0);
    assert.equal(detail.json.value.refNo, "TEN-LEDGERS");
    const before = Number((await booksQuery("select count(*) as n from vouchers"))[0].n);
    const invalid = await run("ledger.saveJournal", { ...input, lines: lines.map((l, i) => i === 9 ? { ...l, credit: 99.99 } : l) });
    assert.equal(invalid.json.ok, false);
    const forbidden = await run("ledger.saveJournal", input, "user-viewer");
    assert.equal(forbidden.json.ok, false);
    assert.equal(Number((await booksQuery("select count(*) as n from vouchers"))[0].n), before);
  });
});


test("expense entry: split payment posts once, rejects invalid writes, preserves audit, and enforces staff gates", async () => {
  await withBooks(async root => {
    writeMode(root, "all");
    const run = (name, data, headers = trusted, ip = "127.0.0.1", userId = "user-admin", method = "POST") => call("/__desktop/fn", { name: `expense-entry.${name}`, method, data, userId }, headers, ip);
    await booksQuery("insert into accounts(id,code,name,type,is_active) values ('exp-rent','11005','Rent Expense','EXPENSE',true),('exp-fuel','11006','Fuel Expense','EXPENSE',true),('exp-cash','1002','Cash','ASSET',true),('exp-bank','1001','Bank','ASSET',true),('exp-ar','2000','Accounts Receivable','ASSET',true) on conflict(code) do nothing");
    const group = { name: "Office expenses", rememberAmounts: true, items: [{ code: "11005", amount: 200, narration: "Rent" }, { code: "11006", amount: 100, narration: "Fuel" }] };
    const created = await run("saveExpenseGroup", group);
    assert.equal(created.json.ok, true, JSON.stringify(created.json));
    const groupId = created.json.value.id;
    const listed = await run("getExpenseEntry", null, trusted, "127.0.0.1", "user-admin", "GET");
    assert.equal(listed.json.value.groups[0].items.length, 2);
    const edited = await run("saveExpenseGroup", { ...group, id:groupId, name:"Office monthly",rememberAmounts:false });
    assert.equal(edited.json.ok,true,JSON.stringify(edited.json));
    const reloaded = await run("getExpenseEntry",null,trusted,"127.0.0.1","user-admin","GET");
    assert.equal(reloaded.json.value.groups[0].name,"Office monthly");
    assert.equal(reloaded.json.value.groups[0].items[0].amount,0);
    const payload = { requestId: "expense-request-00000001", date: "2026-10-24", refNo: "EXP-1", narration: "Office expenses", items: [{ code: "11005", amount: 200, narration: "Rent", payee: "Landlord", receiptNo: "R1" }, { code: "11006", amount: 100, narration: "Fuel" }], payments: [{ code: "1002", amount: 100 }, { code: "1001", amount: 200 }] };
    const defaultSaved = await run("saveExpenseDefault", {code:"1001",userId:"user-viewer"});
    assert.equal(defaultSaved.json.ok,true,JSON.stringify(defaultSaved.json));
    const defaultRead = await run("getExpenseEntry",null,trusted,"127.0.0.1","user-admin","GET");
    assert.equal(defaultRead.json.value.defaultCashAccount,"1001");
    const viewerDefault = await run("getExpenseEntry",null,trusted,"127.0.0.1","user-viewer","GET");
    assert.equal(viewerDefault.json.value.defaultCashAccount,"");
    assert.notEqual((await run("saveExpenseDefault",{code:"11005"})).json.ok,true);
    const manualData = {date:payload.date,refNo:"BEFORE-EXPENSE",narration:"Manual JV",lines:[{code:"11005",debit:1,credit:0},{code:"1001",debit:0,credit:1}]};
    const automatic = await call("/__desktop/fn", {name:"sales.saveReceipt",method:"POST",userId:"user-admin",data:{customerId:"c1",amount:1,advanceAck:1,receiptDate:payload.date,paymentMethod:"CASH",cashAccount:"1002",receiptNo:"AUTO-SEPARATE",autoNumber:true}},trusted);
    assert.equal(automatic.json.ok,true,JSON.stringify(automatic.json));
    const autoJournal = (await booksQuery("select entry_no,jv_no from vouchers where source_type='Receipt' and source_id=$1",[automatic.json.value.id]))[0];
    assert.ok(autoJournal);assert.equal(autoJournal.jv_no,null,"automatic JV has no manual JV number");
    const manualBefore = await call("/__desktop/fn",{name:"ledger.saveJournal",method:"POST",data:manualData,userId:"user-admin"},trusted);
    assert.equal(manualBefore.json.ok,true,JSON.stringify(manualBefore.json));
    assert.equal(manualBefore.json.value.jvNo,"JV-0001","automatic JV does not advance the manual/expense counter");
    const posted = await run("saveExpense", payload);
    assert.equal(posted.json.ok, true, JSON.stringify(posted.json));
    const number = value => Number(String(value).match(/(\d+)$/)?.[1]);
    assert.equal(number(posted.json.value.jvNo),number(manualBefore.json.value.jvNo)+1,"expense continues existing manual JV sequence");
    const manualAfter = await call("/__desktop/fn",{name:"ledger.saveJournal",method:"POST",data:{...manualData,refNo:"AFTER-EXPENSE"},userId:"user-admin"},trusted);
    assert.equal(manualAfter.json.ok,true,JSON.stringify(manualAfter.json));
    assert.equal(number(manualAfter.json.value.jvNo),number(posted.json.value.jvNo)+1,"manual JV continues after expense");
    const id = posted.json.value.id;
    const detail = await call("/__desktop/fn", { name: "ledger.getJournal", method: "GET", data: { id }, userId: "user-admin" }, trusted);
    assert.equal(detail.json.value.lines.length, 4);
    assert.equal(detail.json.value.lines.reduce((n,l) => n + Number(l.debit) - Number(l.credit), 0), 0);
    assert.equal(detail.json.value.lines.reduce((n,l) => n + Number(l.debit), 0), 300);
    assert.match(JSON.stringify(detail.json.value.lines), /Paid to: Landlord.*Receipt: R1/);
    // A failure after nested journal posting rolls the whole voucher back, including numbering/audit.
    await booksQuery("create function fail_expense_marker() returns trigger language plpgsql as $$ begin raise exception 'marker test failure'; end $$");
    await booksQuery("create trigger fail_expense_marker before insert on expense_entry_requests for each row execute function fail_expense_marker()");
    const rollbackBefore = Number((await booksQuery("select count(*) as n from vouchers"))[0].n);
    const failedMarker = await run("saveExpense", { ...payload, requestId: "expense-marker-failure-1" });
    assert.notEqual(failedMarker.json.ok,true);
    assert.equal(Number((await booksQuery("select count(*) as n from vouchers"))[0].n),rollbackBefore);
    await booksQuery("drop trigger fail_expense_marker on expense_entry_requests");
    await booksQuery("drop function fail_expense_marker()");
    const count = async () => Number((await booksQuery("select count(*) as n from vouchers"))[0].n);
    const before = await count();
    const [retry1,retry2] = await Promise.all([run("saveExpense", payload),run("saveExpense", payload)]);
    assert.equal(retry1.json.value.id,id); assert.equal(retry2.json.value.id,id); assert.equal(await count(),before);
    for (const change of [
      { payments: [{ code: "1001", amount: 299.99 }] },
      { payments: [{ code: "11005", amount: 300 }] },
      { payments: [{ code: "1001", amount: 100 }, { code: "1001", amount: 200 }] },
      { items: [{ code: "1001", amount: 300 }] },
      { items: [{ code: "11005", amount: -300 }] },
      { date: "2026-02-31" },
      { items: [{ code: "11005", amount: 200 }, { code: "11006", amount: 101 }] },
    ]) {
      const invalid = await run("saveExpense", { ...payload, requestId: "expense-invalid-000001", ...change });
      assert.notEqual(invalid.json.ok,true,JSON.stringify(change)); assert.equal(await count(),before);
    }
    const changedRetry = await run("saveExpense", { ...payload, refNo: "CHANGED" });
    assert.notEqual(changedRetry.json.ok,true); assert.equal(await count(),before);
    const ip = "192.168.1.21";
    const admin = recordLogin({username:"admin",name:"Admin",role:"ADMIN",user_id:"user-admin"},ip,"");
    const viewer = recordLogin({username:"viewer",name:"Viewer",role:"VIEWER",user_id:"user-viewer"},"192.168.1.22","");
    const tenItems = Array.from({length:10},(_,i)=>({code:i%2?"11005":"11006",amount:30,narration:`Expense ${i+1}`}));
    const viaClient = await run("saveExpense", { ...payload, items:tenItems, requestId: "expense-client-0000001" }, {"x-sjmr-net-session":admin},ip);
    assert.equal(viaClient.json.ok,true,JSON.stringify(viaClient.json));
    assert.equal(Number((await booksQuery("select count(*) as n from voucher_lines where voucher_id=$1",[viaClient.json.value.id]))[0].n),12);
    for (const [name,value] of [["saveExpense",payload],["saveExpenseDefault",{code:"1002"}],["saveExpenseGroup",group],["deleteExpenseGroup",{id:groupId,hiSecPin:"wrong"}]]) {
      const denied = await run(name,value,{"x-sjmr-net-session":viewer},"192.168.1.22","user-admin");
      assert.notEqual(denied.json.ok,true,`${name} viewer refusal`);
    }
    const unprotectedDelete = await run("deleteExpenseGroup", { id:groupId,hiSecPin:"wrong" });
    assert.notEqual(unprotectedDelete.json.ok,true);
    const direct = await call("/__desktop/sql", {session:"expense-forged",text:"insert into expense_entry_groups(id,name,updated_by) values ('forged','Forged','Viewer')",params:[]},{"x-sjmr-net-session":admin},ip);
    assert.equal(direct.status,403); assert.equal(direct.json.code,"raw-sql-closed");
    // The Administrator deletes with the company Hi-Sec PIN.
    const crypto=await import("node:crypto"),salt=crypto.randomBytes(16);
    const pinHash=`pbkdf2$100000$${salt.toString("base64")}$${crypto.pbkdf2Sync("2468",salt,100000,32,"sha256").toString("base64")}`;
    await booksQuery("update settings set hi_sec_pin=$1 where id='company'",[pinHash]);
    const deleted=await run("deleteExpenseGroup",{id:groupId,hiSecPin:"2468"});
    assert.equal(deleted.json.ok,true,JSON.stringify(deleted.json));
    assert.equal(Number((await booksQuery("select count(*) as n from expense_entry_groups"))[0].n),0);
    assert.equal(Number((await booksQuery("select count(*) as n from audit_logs where entity_type='ExpenseGroup'"))[0].n),3);
    assert.equal(Number((await booksQuery("select coalesce(sum(debit-credit),0) as n from voucher_lines"))[0].n),0);
  });
});

test("cheque writer uses the original renderer, validates the company bank and never posts the cheque", async () => {
  await withBooks(async () => {
    const run = (name, data, headers = trusted, ip = "127.0.0.1", userId = "user-admin") => call("/__desktop/fn", {
      name: `cheque-writer.${name}`, method: ["getChequeWriter", "chequeWriterPrinters"].includes(name) ? "GET" : "POST", data, userId,
    }, headers, ip);
    await booksQuery("insert into accounts(id,code,name,type,account_kind) values('cheque-bank','100299','Cheque test bank','ASSET','bank')");
    const initial = await run("getChequeWriter");
    assert.equal(initial.json.ok, true, JSON.stringify(initial.json));
    const { config } = initial.json.value;
    assert.equal(Object.keys(config.layouts).length, 42);
    assert.equal((await booksQuery("select count(*)::int n from cheque_writer_settings"))[0].n, 0, "viewing leaves settings unchanged");
    const { defaultCalibration } = await import("../src/lib/cheque-writer-model.ts");
    const payload = { bankId: "cheque-bank", layout: config.layouts.ADCB, calibration: defaultCalibration(), values: {
      number: "000123", payee: "Example Trading", amount: "1234.50", date: "2026-10-26", blankDate: false,
      crossed: true, crossing: 1, noBearer: false, payeeCaps: true, style: "spelled_fils", wording: null,
    } };
    const tables = (await booksQuery("select tablename from pg_tables where schemaname='public'")).map(row => row.tablename);
    const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async table => [table,
      await booksQuery(`select row_to_json(t) as value from "${table.replaceAll('"', '""')}" t order by row_to_json(t)::text`),
    ])));
    const before = await snapshot();
    const preview = await run("renderChequeWriter", payload);
    assert.equal(preview.json.ok, true, JSON.stringify(preview.json));
    assert.ok(preview.json.value.scene.printed.some((item) => item.k === "text" && /example trading/i.test(item.text)), "the browser draws the preview from these numbers");
    assert.match(preview.json.value.words, /Thousand/i);
    const pdf = await run("outputChequeWriter", { ...payload, action: "pdf" });
    assert.equal(pdf.json.ok, true, JSON.stringify(pdf.json));
    assert.equal(Buffer.from(pdf.json.value.pdf, "base64").subarray(0,5).toString(), "%PDF-");
    assert.deepEqual(await snapshot(), before, "PDF and preview leave the books and design settings unchanged");
    for (const bad of [{ bankId: "another-company-bank" }, { values: { ...payload.values, date: "2026-02-30" } }, { values: { ...payload.values, amount: "1.001" } }, { calibration: { ...payload.calibration, scale: 0 } }]) {
      assert.notEqual((await run("outputChequeWriter", { ...payload, ...bad, action: "pdf" })).json.ok, true);
    }
    assert.deepEqual(await snapshot(), before);
    const save = await run("saveChequeWriter", { kind: "calibration", revision: 0, bankId: payload.bankId, layoutId: "ADCB", calibration: { ...payload.calibration, x: 8 } });
    assert.equal(save.json.ok, true, JSON.stringify(save.json));
    assert.equal(save.json.value.config.banks["cheque-bank"].calibration.ADCB.x, 8);
    const stale = await run("saveChequeWriter", { kind: "delete", revision: 0, id: "ENBD" });
    assert.notEqual(stale.json.ok, true);
    const assigned = await run("saveChequeWriter", { kind: "delete", revision: 1, id: "ADCB" });
    assert.notEqual(assigned.json.ok, true);
    const badImport = await run("saveChequeWriter", { kind: "layouts", revision: 1, layouts: { BROKEN: { id: "BROKEN", fields: {} } }, replace: false });
    assert.notEqual(badImport.json.ok, true);
    const reserved = await run("saveChequeWriter", { kind: "layouts", revision: 1, layouts: { constructor: { ...config.layouts.ADCB, id: "constructor", display_name: "Reserved layout" } }, replace: true });
    assert.notEqual(reserved.json.ok, true);
    const forgedAssignment = await run("saveChequeWriter", { kind: "calibration", revision: 1, bankId: payload.bankId, layoutId: "constructor", calibration: payload.calibration });
    assert.notEqual(forgedAssignment.json.ok, true);
    assert.equal((await run("getChequeWriter")).json.value.config.revision, 1);
    // One save for the layout and the account's calibration together (the "Save all layout settings" button).
    const adcb = { ...config.layouts.ADCB };
    const allSave = await run("saveChequeWriter", { kind: "all", revision: 1, bankId: payload.bankId, isNew: false, layout: adcb, calibration: { ...payload.calibration, x: 9, crossingDefaults: { crossed: false, crossing: 2, noBearer: true } } });
    assert.equal(allSave.json.ok, true, JSON.stringify(allSave.json));
    assert.equal(allSave.json.value.config.revision, 2);
    assert.equal(allSave.json.value.config.banks["cheque-bank"].calibration.ADCB.x, 9);
    assert.deepEqual(allSave.json.value.config.banks["cheque-bank"].calibration.ADCB.crossingDefaults, { crossed: false, crossing: 2, noBearer: true }, "the crossing start choice is stored with the bank account");
    const allNew = await run("saveChequeWriter", { kind: "all", revision: 2, bankId: payload.bankId, isNew: true, layout: { ...adcb, id: "NEWBANK", display_name: "New bank layout" }, calibration: { ...payload.calibration, x: 3 } });
    assert.equal(allNew.json.ok, true, JSON.stringify(allNew.json));
    const saved = allNew.json.value.config;
    assert.ok(saved.layouts.NEWBANK, "the new layout is stored");
    assert.equal(saved.banks["cheque-bank"].layoutId, "NEWBANK");
    assert.equal(saved.banks["cheque-bank"].calibration.NEWBANK.x, 3);
    assert.equal(saved.banks["cheque-bank"].calibration.ADCB.x, 9, "the other layout's calibration is kept");
    for (const [why, input] of [
      ["new layout with an id that exists", { revision: 3, isNew: true, layout: adcb }],
      ["edit of a layout that does not exist", { revision: 3, isNew: false, layout: { ...adcb, id: "GONE" } }],
      ["reserved id", { revision: 3, isNew: true, layout: { ...adcb, id: "constructor" } }],
      ["old revision", { revision: 1, isNew: false, layout: adcb }],
      ["another company's bank", { revision: 3, isNew: false, layout: adcb, bankId: "another-company-bank" }],
    ]) {
      const refused = await run("saveChequeWriter", { kind: "all", bankId: payload.bankId, calibration: payload.calibration, ...input });
      assert.notEqual(refused.json.ok, true, why);
    }
    assert.equal((await run("getChequeWriter")).json.value.config.revision, 3);
    const viewer = recordLogin({ username: "viewer", name: "Viewer", role: "VIEWER", user_id: "user-viewer" }, "192.168.1.20", "");
    const denied = await run("outputChequeWriter", { ...payload, action: "pdf" }, { "x-sjmr-net-session": viewer }, "192.168.1.20");
    assert.notEqual(denied.json.ok, true, "a supplied administrator id cannot grant print permission");
  });
});

test("cheque writer keeps an optional imported Custom List of payees: staff cannot change it, stale saves are refused, empty removes it", async () => {
  await withBooks(async () => {
    const run = (name, data, headers = trusted, ip = "127.0.0.1", userId = "user-admin") =>
      call(
        "/__desktop/fn",
        {
          name: `cheque-writer.${name}`,
          method: name === "getChequeWriter" ? "GET" : "POST",
          data,
          userId,
        },
        headers,
        ip,
      );
    assert.equal(
      (await run("getChequeWriter")).json.value.config.payees,
      undefined,
      "no Custom List until one is imported",
    );
    const viewer = recordLogin(
      { username: "viewer", name: "Viewer", role: "VIEWER", user_id: "user-viewer" },
      "192.168.1.20",
      "",
    );
    assert.notEqual(
      (
        await run(
          "saveChequeWriter",
          { kind: "payees", revision: 0, payees: ["Nope"] },
          { "x-sjmr-net-session": viewer },
          "192.168.1.20",
        )
      ).json.ok,
      true,
    );
    const saved = await run("saveChequeWriter", {
      kind: "payees",
      revision: 0,
      payees: [" ACME, LLC ", "Beta", "Beta", ""],
    });
    assert.equal(saved.json.ok, true, JSON.stringify(saved.json));
    assert.deepEqual(saved.json.value.config.payees, ["ACME, LLC", "Beta"]);
    assert.equal(saved.json.value.config.revision, 1);
    assert.deepEqual((await run("getChequeWriter")).json.value.config.payees, [
      "ACME, LLC",
      "Beta",
    ]);
    assert.notEqual(
      (await run("saveChequeWriter", { kind: "payees", revision: 0, payees: ["Late"] })).json.ok,
      true,
      "a stale revision is refused",
    );
    for (const bad of [["a\u0001b"], [1], "text", ["x".repeat(501)]])
      assert.notEqual(
        (await run("saveChequeWriter", { kind: "payees", revision: 1, payees: bad })).json.ok,
        true,
      );
    assert.equal((await run("getChequeWriter")).json.value.config.revision, 1);
    const removed = await run("saveChequeWriter", { kind: "payees", revision: 1, payees: [] });
    assert.equal(removed.json.ok, true, JSON.stringify(removed.json));
    assert.equal(removed.json.value.config.payees, undefined);
  });
});

test("cheque writer protects design changes for staff; Admin on the main PC changes them", async () => {
  await withBooks(async root => {
    const run=(name,data,headers=trusted,ip="127.0.0.1",userId="user-admin")=>call("/__desktop/fn",{name:`cheque-writer.${name}`,method:name==="getChequeWriter"?"GET":"POST",data,userId},headers,ip);
    const original=(await run("getChequeWriter")).json.value.config;
    assert.equal(original.revision,0,"a separate company starts with its own default designs");
    const copy={...structuredClone(original.layouts.ADCB),id:"CUSTOM_TEST",display_name:"Custom test layout"};
    const save={kind:"layouts",revision:0,layouts:{CUSTOM_TEST:copy},replace:false};
    const viewer=recordLogin({username:"viewer",name:"Viewer",role:"VIEWER",user_id:"user-viewer"},"192.168.1.20","");
    assert.notEqual((await run("saveChequeWriter",save,{"x-sjmr-net-session":viewer},"192.168.1.20")).json.ok,true);
    assert.equal((await run("saveChequeWriter",save)).json.ok,true);
    assert.equal((await run("saveChequeWriter",{kind:"delete",revision:1,id:"CUSTOM_TEST"})).json.ok,true);
    assert.equal((await run("saveChequeWriter",{...save,revision:2})).json.ok,true);
    assert.equal((await run("getChequeWriter")).json.value.config.revision,3);
    rememberLicense({state:"active",canPost:false,maxClients:5,maxCompanies:5,modules:null});
    assert.notEqual((await run("saveChequeWriter",{kind:"delete",revision:3,id:"CUSTOM_TEST"})).json.ok,true,"read-only licence cannot change designs");
  });
});

test("security fixes: a document link needs View on that document's module, and reference lists need an active staff member", async () => {
  await withBooks(async (root) => {
    writeMode(root, "on");
    await booksQuery("insert into invoices (id, invoice_no, customer_id, customer_name, invoice_date) values ('inv-1', 'INV-9001', 'c1', 'Alpha Trading', '2026-10-01') on conflict do nothing").catch(() => undefined);
    const viewer = recordLogin({ username: "viewer", name: "Viewer", role: "VIEWER", user_id: "user-viewer" }, "192.168.1.30", "");
    const resolve = (headers, ip) => call("/__desktop/fn", { name: "doc-ref.resolveDocRef", method: "GET", data: { kind: "Invoice", no: "INV-9001" }, userId: "user-admin" }, headers, ip);
    const allowed = await resolve({ "x-sjmr-net-session": viewer }, "192.168.1.30");
    assert.equal(allowed.status, 200, JSON.stringify(allowed.json));
    await booksQuery("update staff_users set permissions=$1 where user_id='user-viewer'", [JSON.stringify({ invoices: { view: false, add: false, edit: false, delete: false } })]);
    const refused = await resolve({ "x-sjmr-net-session": viewer }, "192.168.1.30");
    assert.notEqual(refused.status, 200, JSON.stringify(refused.json));
    assert.match(String(refused.json.error), /permission/i);
    await booksQuery("update staff_users set is_active=false where user_id='user-viewer'");
    const places = await call("/__desktop/fn", { name: "tax-rates.listTaxRates", method: "GET", data: null, userId: "user-viewer" }, { "x-sjmr-net-session": viewer }, "192.168.1.30");
    assert.notEqual(places.status, 200, JSON.stringify(places.json));
  });
});


test("main-PC staff daily actions retain role permissions with the host token", async () => {
  await withBooks(async (root) => {
    const demo = JSON.parse(fs.readFileSync(path.join(repo, "public", "demo", "sjmr-demo-uae.json"), "utf8"));
    await createDemoCompany({ country: "AE", file: demo }, null);
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    writeMode(root, "all");
    const customer = (await booksQuery("select id from customers order by customer_code limit 1"))[0].id;
    for (const role of ["SALES", "ACCOUNTANT", "VIEWER"]) {
      const user = `daily-${role}`;
      await booksQuery("insert into staff_users(id,user_id,username,name,role,permissions,is_active,password_hash) values($1,$1,$1,$1,$2,'{}',true,'plain$test')", [user, role]);
      const session = recordLogin({ username: user, name: user, role, user_id: user }, "127.0.0.1");
      const headers = { ...trusted, "x-sjmr-net-session": session };
      const run = (name, data, method = "GET") => call("/__desktop/fn", { name, method, data, userId: user }, headers);
      const check = response => {
        assert.equal(response.status, 200, JSON.stringify(response.json));
        assert.doesNotMatch(JSON.stringify(response.json), /"(?:password_hash|hi_sec_pin)"\s*:/);
        return response.json.value;
      };
      check(await run("dashboard.getDashboardStats", {}));
      check(await run("sales.listInvoices", {}));
      const payload = { customerId: customer, invoiceDate: "2026-11-06", paymentMethod: "CREDIT", items: [{ description: "Daily test", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 5 }] };
      const sale = await run("sales.saveInvoice", payload, "POST");
      if (role === "VIEWER") {
        assert.notEqual(sale.status, 200, "viewer cannot save an invoice");
        const id = (await booksQuery("select id from invoices limit 1"))[0].id;
        check(await run("sales.getPrintDoc", { kind: "invoice", id }));
        assert.notEqual((await run("sales.saveReceipt", { customerId: customer, amount: 1, receiptDate: "2026-11-06", paymentMethod: "CASH", cashAccount: "1002" }, "POST")).status, 200);
      } else {
        const invoice = check(sale);
        check(await run("sales.getPrintDoc", { kind: "invoice", id: invoice.id }));
        check(await run("sales.saveReceipt", { customerId: customer, invoiceId: invoice.id, amount: 1, receiptDate: "2026-11-06", paymentMethod: "CASH", cashAccount: "1002" }, "POST"));
      }
    }
  });
});
