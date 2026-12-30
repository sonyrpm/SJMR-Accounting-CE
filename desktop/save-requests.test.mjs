// PSQL Phase 2b (Plan v3 section 7): idempotent saves on the main PC, PGlite. Real books server, real bundle, real handlers.
// Harness copied from server-fns-host.test.mjs. Synthetic books only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, networkSessionLive, recordLogin, rememberLicense } from "./books-server.mjs";
import { handleSuperAdminSecurityHttp, hashSecret } from "./superadmin-security-store.mjs";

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
const run = (name, data, extra = {}, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId, ...extra }, trusted);
const count = async (table) => Number((await booksQuery(`select count(*) as n from ${table}`))[0].n);
let seq = 0;
const newId = () => `test-req-${process.pid}-${++seq}-abcdef123456`;

test("lost answers on invoice, receipt, purchase and vendor payment replay without changing financial rows", async () => {
  await withBooks(async () => {
    await booksQuery("update places_of_supply set is_default = (id = 'place-ajm')");
    for (const [code, name, type] of [["10000", "Sales", "REVENUE"], ["12000", "Purchases", "EXPENSE"], ["2000", "Receivables", "ASSET"], ["5000", "Payables", "LIABILITY"], ["2010", "Input tax", "ASSET"], ["6014", "Output tax", "LIABILITY"], ["1005", "PDC receivable", "ASSET"], ["6003", "PDC payable", "LIABILITY"]]) {
      await booksQuery("insert into accounts (id, code, name, type, is_active) values ($1,$2,$3,$4,true) on conflict (code) do nothing", [`replay-${code}`, code, name, type]);
    }
    await booksQuery("insert into suppliers (id, supplier_code, name) values ('replay-vendor', 'REPLAY-V', 'Replay Vendor')");
    const snapshot = async () => {
      const result = {};
      for (const table of ["invoices", "purchases", "receipts", "vendor_payments", "vouchers", "voucher_lines", "customers", "suppliers"])
        result[table] = await booksQuery(`select to_jsonb(t) as row from ${table} t order by to_jsonb(t)::text collate "C"`);
      return result;
    };
    const replay = async (name, data) => {
      const requestId = newId();
      const first = await run(name, data, { requestId });
      assert.equal(first.json.ok, true, `${name}: ${JSON.stringify(first.json)}`);
      const committed = await snapshot();
      // The caller lost this result after the save committed, and sends the same request again.
      const again = await run(name, data, { requestId });
      assert.equal(again.json.ok, true, `${name}: ${JSON.stringify(again.json)}`);
      assert.deepEqual(again.json.value, first.json.value, `${name}: original result returned`);
      assert.deepEqual(await snapshot(), committed, `${name}: no second posting or balance change`);
      const row = (await booksQuery("select state, atomic from save_requests where request_id=$1", [requestId]))[0];
      assert.deepEqual(row, { state: "done", atomic: true });
      return first.json.value;
    };
    const items = [{ description: "Replay service", quantity: 1, unitPrice: 100, amount: 100, vatAmount: 5 }];
    const invoice = await replay("sales.saveInvoice", { customerId: "c1", invoiceDate: "2026-10-24", items, paymentMethod: "CREDIT", taxRateId: "tax-vat5" });
    const invoiceTotal = Number((await booksQuery("select total_amount from invoices where id=$1", [invoice.id]))[0].total_amount);
    assert.equal(invoiceTotal, 105);
    await replay("sales.saveReceipt", { customerId: "c1", invoiceId: invoice.id, amount: invoiceTotal, receiptDate: "2026-10-24", paymentMethod: "PDC", cashAccount: "1005", chequeNo: "REPLAY-R", chequeDate: "2026-12-01" });
    const purchase = await replay("purchases.savePurchase", { supplierId: "replay-vendor", supplierInvNo: "REPLAY-P", purchaseDate: "2026-10-24", items, chargeType: "EXPENSE", paymentMethod: "CREDIT", taxRateId: "tax-vat5" });
    const purchaseTotal = Number((await booksQuery("select total_amount from purchases where id=$1", [purchase.id]))[0].total_amount);
    assert.equal(purchaseTotal, 105);
    await replay("purchases.saveVendorPayment", { supplierId: "replay-vendor", purchaseId: purchase.id, amount: purchaseTotal, paymentDate: "2026-10-24", paymentMethod: "PDC", cashAccount: "6003", chequeNo: "REPLAY-P", chequeDate: "2026-12-01" });
    const balance = (await booksQuery("select coalesce(sum(debit),0) - coalesce(sum(credit),0) as difference from voucher_lines"))[0];
    assert.equal(Number(balance.difference), 0);
  });
});

async function journalSetup() {
  await booksQuery("insert into accounts(id, code, name, type, is_active) values ('idem-exp','11005','Rent Expense','EXPENSE',true),('idem-bank','1001','Bank','ASSET',true) on conflict(code) do nothing");
  return (ref, amount = 100) => ({ date: "2026-10-24", refNo: ref, narration: "Idempotency test", lines: [
    { code: "11005", debit: amount, credit: 0, narration: "rent" }, { code: "1001", debit: 0, credit: amount, narration: "bank" }] });
}

test("idempotent-save-lost-ack: the answer of a committed save is lost; the resend with the same id returns the same voucher, no second voucher", async () => {
  await withBooks(async () => {
    const input = await journalSetup();
    const id = newId();
    const before = await count("vouchers");
    const first = await run("ledger.saveJournal", input("LOST-ACK"), { requestId: id });
    assert.equal(first.json.ok, true, JSON.stringify(first.json));
    // the client never saw `first` (connection dropped after COMMIT): it resends the same request
    const again = await run("ledger.saveJournal", input("LOST-ACK"), { requestId: id });
    assert.equal(again.status, 200);
    assert.deepEqual(again.json.value, first.json.value, "stored result replayed: same id and voucher number");
    assert.equal(await count("vouchers"), before + 1);
    const row = (await booksQuery("select user_id, kind, state, atomic, doc_id from save_requests where request_id = $1", [id]))[0];
    assert.deepEqual({ ...row }, { user_id: "user-admin", kind: "ledger.saveJournal", state: "done", atomic: true, doc_id: first.json.value.id });
    // Same transaction: when the request row cannot be written, the voucher is rolled back with it.
    await booksQuery("create function idem_refuse() returns trigger language plpgsql as $$ begin raise exception 'request row refused'; end $$");
    await booksQuery("create trigger idem_refuse before insert on save_requests for each row execute function idem_refuse()");
    const mid = await count("vouchers");
    const refused = await run("ledger.saveJournal", input("SAME-TX"), { requestId: newId() });
    assert.equal(refused.json.ok, false);
    assert.equal(await count("vouchers"), mid, "voucher rolled back together with its request row");
    await booksQuery("drop trigger idem_refuse on save_requests");
  });
});

test("idempotent-save-lost-ack: a save that failed leaves no request row, so the retry with the same id really saves", async () => {
  await withBooks(async () => {
    const input = await journalSetup();
    const id = newId();
    const bad = input("RETRY-OK");
    bad.lines[1].credit = 99.99;
    const failed = await run("ledger.saveJournal", bad, { requestId: id });
    assert.equal(failed.json.ok, false);
    assert.equal(await count("save_requests"), 0);
    const before = await count("vouchers");
    const ok = await run("ledger.saveJournal", input("RETRY-OK"), { requestId: id });
    assert.equal(ok.json.ok, true, JSON.stringify(ok.json));
    assert.equal(await count("vouchers"), before + 1);
  });
});

test("idempotent-save-lost-ack: commit happened but the result was not stored: the resend is refused as already saved, nothing doubled", async () => {
  await withBooks(async () => {
    const input = await journalSetup();
    const id = newId();
    assert.equal((await run("ledger.saveJournal", input("PENDING"), { requestId: id })).json.ok, true);
    await booksQuery("update save_requests set state = 'pending', result = null where request_id = $1", [id]);
    const before = await count("vouchers");
    const again = await run("ledger.saveJournal", input("PENDING"), { requestId: id });
    assert.equal(again.status, 409);
    assert.equal(again.json.code, "save-already-done");
    assert.equal(await count("vouchers"), before);
  });
});

test("idempotent-save-double-click: two sends of one save at the same time make one voucher", async () => {
  await withBooks(async () => {
    const input = await journalSetup();
    const id = newId();
    const before = await count("vouchers");
    const [a, b] = await Promise.all([run("ledger.saveJournal", input("DOUBLE"), { requestId: id }), run("ledger.saveJournal", input("DOUBLE"), { requestId: id })]);
    const oks = [a, b].filter((r) => r.json.ok === true);
    assert.ok(oks.length >= 1, JSON.stringify([a.json, b.json]));
    for (const r of [a, b]) if (!r.json.ok) assert.equal(r.json.code, "save-already-done", JSON.stringify(r.json));
    if (oks.length === 2) assert.deepEqual(oks[0].json.value, oks[1].json.value);
    assert.equal(await count("vouchers"), before + 1);
    // without a request id the old behaviour stays: two presses are two saves (the window's double-click guard is client side)
    await run("ledger.saveJournal", input("NO-ID"));
    await run("ledger.saveJournal", input("NO-ID"));
    assert.equal(await count("vouchers"), before + 3);
  });
});

test("idempotent-android-retry: the phone reconnects with a new session of the same user and resends; another user cannot reuse the id", async () => {
  await withBooks(async () => {
    const input = await journalSetup();
    await booksQuery("insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-admin2','user-admin2','admin2','Admin Two','ADMIN','{}',true,'plain$x')");
    const id = newId();
    const phone1 = await windowSignIn("user-admin");
    const first = await call("/__desktop/fn", { name: "ledger.saveJournal", method: "POST", data: input("ANDROID"), userId: "user-admin", requestId: id }, { ...phone1, "x-test-raw": "1" }, "192.168.1.50");
    assert.equal(first.json.ok, true, JSON.stringify(first.json));
    const before = await count("vouchers");
    // Android lost Wi-Fi, signed in again (new session) and resent the pending save
    const rows = await booksQuery("select user_id, username, name, role from staff_users where user_id = 'user-admin'");
    const phone2 = { "x-sjmr-net-session": recordLogin({ ...rows[0] }, "192.168.1.50", "") };
    const resend = await call("/__desktop/fn", { name: "ledger.saveJournal", method: "POST", data: input("ANDROID"), userId: "user-admin", requestId: id }, { ...phone2, "x-test-raw": "1" }, "192.168.1.50");
    assert.equal(resend.json.ok, true, JSON.stringify(resend.json));
    assert.deepEqual(resend.json.value, first.json.value);
    assert.equal(await count("vouchers"), before);
    const other = await run("ledger.saveJournal", input("ANDROID"), { requestId: id }, "user-admin2");
    assert.equal(other.status, 409);
    assert.equal(other.json.code, "request-id-reused");
    const otherAction = await run("ledger.saveJournal", input("ANDROID"), { requestId: id }, "user-admin");
    assert.equal(otherAction.json.ok, true, "same user, same action: replay");
    assert.equal(await count("vouchers"), before);
  });
});

test("save request ids: invalid ids are refused before anything runs; reads ignore the id; old rows are pruned when books are prepared", async () => {
  await withBooks(async (root) => {
    const input = await journalSetup();
    const before = await count("vouchers");
    for (const bad of ["short", "has space in it 1234567", 123456789012345, "x".repeat(101)]) {
      const r = await run("ledger.saveJournal", input("BAD-ID"), { requestId: bad });
      assert.equal(r.status, 400, String(bad));
      assert.equal(r.json.code, "request-id-invalid");
    }
    assert.equal(await count("vouchers"), before);
    const read = await run("ledger.listAccounts", { q: "" }, { requestId: newId() }, "user-admin", "GET");
    assert.equal(read.status, 200);
    assert.equal(await count("save_requests"), 0, "reads write no request rows");
    await booksQuery("insert into save_requests (request_id, user_id, kind, state, created_at) values ('old-request-0000000001','user-admin','ledger.saveJournal','done', now() - interval '31 days'), ('new-request-0000000001','user-admin','ledger.saveJournal','done', now() - interval '29 days')");
    await closeBooks();
    await initBooks(root);
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    windowSessions.clear();
    assert.equal((await run("ledger.listAccounts", { q: "" }, {}, "user-admin", "GET")).status, 200);
    const left = (await booksQuery("select request_id from save_requests order by request_id")).map((r) => r.request_id);
    assert.deepEqual(left, ["new-request-0000000001"]);
  });
});

test("a window's raw SQL can never write save request rows (only the main PC, inside the save)", async () => {
  const { staffSqlGuard } = await import("./sql-guard.mjs");
  for (const text of ["insert into save_requests (request_id, user_id, kind) values ('x','y','z')", "update save_requests set state = 'done'", "delete from save_requests", "truncate save_requests"]) {
    for (const role of ["ADMIN", "ACCOUNTANT", "SALES"]) assert.equal(staffSqlGuard({ role, text }).ok, false, `${role}: ${text}`);
  }
  assert.equal(staffSqlGuard({ role: "ADMIN", text: "select * from save_requests" }).ok, true);
});
