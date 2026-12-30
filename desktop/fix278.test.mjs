// Fix 278: a document is locked automatically only when Refresh status reads the provider's approval, and only while the setting is on.
// Real books server, real bundle, a fake provider behind the same host hook the program uses.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, rememberLicense } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");
const HOST_TOKEN = "host-token-test";
const trusted = { "x-sjmr-host-token": HOST_TOKEN };

const captureRes = () => ({ statusCode: 0, body: "", setHeader() {}, end(text) { this.body = String(text || ""); } });
function jsonReq(body, headers = {}, ip = "127.0.0.1", method = "POST") {
  return { method, headers, socket: { remoteAddress: ip }, on(event, fn) { if (event === "data" && method === "POST") fn(Buffer.from(JSON.stringify(body))); if (event === "end") fn(); } };
}
let booksRoot = "";
async function call(pathname, body, headers = trusted, ip = "127.0.0.1", method = "POST") {
  if (headers && headers["x-sjmr-host-token"] && !headers["x-sjmr-net-session"] && !headers["x-sjmr-superadmin-session"] && body && body.userId && ip === "127.0.0.1") {
    headers = { ...headers, ...(await windowSessionHeaders(body.userId, booksRoot)) };
  }
  const res = captureRes();
  await handleBooksRequest(jsonReq(body, headers, ip, method), res, new URL(`http://127.0.0.1${pathname}`), 18765);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
}
let bundleDir = "";
async function buildBundle() {
  if (bundleDir) return bundleDir;
  const { buildServerFns } = await import(pathToFileURL(path.join(repo, "scripts", "build-server-fns.mjs")).href);
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix278-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix278-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    const limited = JSON.stringify({ inventory: { view: true } });
    for (const [id, user, name, role, perms] of [
      ["s-admin", "admin", "Admin", "ADMIN", "{}"],
      ["s-acc", "limited", "Limited", "ACCOUNTANT", limited],
    ]) {
      await booksQuery(
        `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$4,$5,$6,true,$7)`,
        [id, `user-${user}`, user, name, role, perms, "plain$x"],
      );
    }
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}




const fakeProvider = (answers) => async (op) => {
  if (op === "status") return { ready: true, provider: "aigentrix", providerLabel: "Aigentrix", environment: answers.env || "SANDBOX", providerCompanyId: "1", keySaved: true, keyHint: "1234", mainWindow: true };
  if (op === "entryStatus") return { ok: true, status: answers.status, taxStatus: answers.taxStatus || "" };
  if (op === "findEntry") return { ok: false };
  throw new Error("unexpected " + op);
};
async function seed(autoLock) {
  await booksQuery("update settings set einvoice_enabled = true, einvoice_free_plan = false, einvoice_auto_lock = $1 where id = 'company'", [autoLock]);
  await booksQuery("insert into customers (id, customer_code, name) values ('c1','C-1','Alpha')");
  for (const [id, no] of [["inv1", "INV-1"], ["inv2", "INV-2"]]) {
    await booksQuery("insert into invoices (id, invoice_no, customer_id, total_amount, einvoice_provider, einvoice_env, einvoice_entry_id, einvoice_status) values ($1,$2,'c1',105,'aigentrix','SANDBOX','E1','SUBMITTED')", [id, no]);
  }
}
const refresh = (id) => run("ae-einvoice.refreshProviderStatus", { kind: "invoice", id });
const sentAt = async (id) => (await booksQuery("select einvoice_sent_at, einvoice_sent_by from invoices where id = $1", [id]))[0];
const withFake = async (answers, fn) => {
  const before = globalThis.__sjmrFnHost;
  globalThis.__sjmrFnHost = () => ({ einvoiceProvider: fakeProvider(answers) });
  try { return await fn(); } finally { globalThis.__sjmrFnHost = before; }
};

test("Refresh status locks the document only when the provider says approved, and says so", async () => {
  await withBooks(async () => {
    await seed(true);
    await withFake({ status: "SUBMITTED" }, async () => {
      const r = await refresh("inv1");
      assert.equal(r.json.ok, true, JSON.stringify(r.json));
      assert.doesNotMatch(r.json.value.message, /locked/);
      assert.equal((await sentAt("inv1")).einvoice_sent_at, null, "still being processed: not locked");
    });
    await withFake({ status: "ACKNOWLEDGED", taxStatus: "ACKNOWLEDGED" }, async () => {
      const r = await refresh("inv1");
      assert.equal(r.json.ok, true, JSON.stringify(r.json));
      assert.match(r.json.value.message, /now locked/);
      const row = await sentAt("inv1");
      assert.ok(row.einvoice_sent_at, "locked");
      assert.ok(row.einvoice_sent_by);
      assert.equal((await booksQuery("select count(*)::int as n from audit_logs where action = 'EINVOICE_AUTO_LOCKED' and entity_id = 'inv1'"))[0].n, 1);
      const again = await refresh("inv1");
      assert.equal(again.json.ok, true);
      assert.equal((await booksQuery("select count(*)::int as n from audit_logs where action = 'EINVOICE_AUTO_LOCKED' and entity_id = 'inv1'"))[0].n, 1, "a second refresh does not lock or audit again");
    });
    await withFake({ status: "DELIVERED" }, async () => {
      const r = await refresh("inv2");
      assert.match(r.json.value.message, /now locked/, "Delivered counts as approved");
    });
    // the locked invoice cannot be edited or deleted (Fix 265 rule)
    const edit = await run("sales.deleteInvoice", { id: "inv1", hiSecPin: "x" });
    assert.equal(edit.json.ok, false);
  });
});

test("with the setting OFF nothing is locked by Refresh status", async () => {
  await withBooks(async () => {
    await seed(false);
    await withFake({ status: "ACKNOWLEDGED", taxStatus: "ACKNOWLEDGED" }, async () => {
      const r = await refresh("inv1");
      assert.equal(r.json.ok, true, JSON.stringify(r.json));
      assert.doesNotMatch(r.json.value.message, /locked/);
      assert.equal((await sentAt("inv1")).einvoice_sent_at, null);
      assert.equal((await booksQuery("select einvoice_status from invoices where id = 'inv1'"))[0].einvoice_status, "ACKNOWLEDGED", "the status itself is still saved");
    });
  });
});

test("wiring: sending never locks; the switch is saved and shown; the Mark button stays for a connected provider", () => {
  const read = (p) => fs.readFileSync(path.join(repo, p), "utf8");
  const actions = read("src/lib/server/ae-einvoice.ts");
  assert.doesNotMatch(actions, /await markSentRow\(sql, kind, id, staff\.name \|\| staff\.username \|\| "", built\.uuid\);\n\s+await writeAudit\(sql, staff, \{\n\s+action: "EINVOICE_SENT_TO_PROVIDER"/);
  assert.equal((actions.match(/EINVOICE_AUTO_LOCKED/g) || []).length, 1, "one place locks by itself");
  assert.match(actions, /if \(\(mayLock \|\| real\) && providerApproved\(\{ provider: before\.provider, status, taxStatus \}\) && \(real \|\| \(await autoLockOn\(sql\)\)\)\)/);
  assert.match(actions, /const real = before\.env === "LIVE";/, "Fix 906: every real e-invoice is locked without the switch");
  assert.match(read("migrations/0101_einvoice_auto_lock.sql"), /einvoice_auto_lock boolean not null default true/);
  assert.match(read("src/lib/books-repair.ts"), /einvoice_auto_lock boolean not null default true/);
  assert.match(read("src/lib/server/masters.ts"), /typeof data\.einvoice_auto_lock === "boolean"/);
  assert.match(read("src/routes/_authed/settings.tsx"), /Lock the document automatically when the provider approves it/);
  const button = read("src/components/einvoice-button.tsx");
  assert.match(button, /\{!state && step === "" && maySend \? \(/, "the Mark button is not hidden by a connected provider");
  assert.match(button, /Mark as sent \(sent outside SJMR\)/);
  assert.match(read("src/components/einvoice-provider-box.tsx"), /if \(what !== "check"\) notifyStatusChanged\(\)/);
});
