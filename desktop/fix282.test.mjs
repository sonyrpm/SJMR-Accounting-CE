// Fix 282: bulk edit of customers and vendors (place of supply, city, status, WhatsApp options): preview, apply, undo, permissions. Real books server.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix282-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix282-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    const limited = JSON.stringify({ customers: { view: true, edit: true }, vendors: { view: true }, bulkEdit: { view: false } });
    const custOnly = JSON.stringify({ customers: { view: true, edit: true }, vendors: { view: true, edit: false }, inventory: { view: true, edit: false } });
    for (const [id, user, name, role, perms] of [
      ["s-admin", "admin", "Admin", "ADMIN", "{}"],
      ["s-acc", "limited", "Limited", "ACCOUNTANT", limited],
      ["s-cust", "custonly", "Cust", "ACCOUNTANT", custOnly],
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



import { hashPassword } from "../src/lib/password.ts";

const PIN = "4321";
async function seed() {
  await booksQuery("alter table settings add column if not exists hi_sec_pin text");
  await booksQuery("update settings set hi_sec_pin = $1 where id = 'company'", [await hashPassword(PIN)]);
  // the place list is seeded by the action itself (ensurePlaces): one preview makes it exist
  await run("bulk-edit-parties.previewBulkParties", { side: "customer", ids: ["none"], spec: { city: "X" } }, "user-admin", "GET");
  await booksQuery("alter table customers add column if not exists city text");
  await booksQuery("alter table suppliers add column if not exists city text");
  const places = await booksQuery("select id, name from places_of_supply where is_active is not false order by sort_order limit 2");
  assert.equal(places.length, 2, "the books have places of supply");
  const customers = [["c1", "C001", "Alpha Trading", "Ajman"], ["c2", "C002", "Beta Stores", null], ["c3", "C003", "Gamma LLC", "Dubai"]];
  for (const [id, code, name, city] of customers) {
    await booksQuery("insert into customers (id, customer_code, name, city, balance) values ($1,$2,$3,$4,125.5)", [id, code, name, city]);
  }
  await booksQuery("insert into suppliers (id, supplier_code, name, balance) values ('v1','V001','Delta Supplies',40), ('v2','V002','Echo Parts',0)");
  return places.map((p) => ({ id: String(p.id), name: String(p.name) }));
}
const cust = async (id) => (await booksQuery("select * from customers where id = $1", [id]))[0];
const vend = async (id) => (await booksQuery("select * from suppliers where id = $1", [id]))[0];
const preview = (side, ids, spec, user = "user-admin", extra = {}) => run("bulk-edit-parties.previewBulkParties", { side, ids, spec, ...extra }, user, "GET");
const apply = (side, ids, spec, tokens, extra = {}, user = "user-admin") => run("bulk-edit-parties.applyBulkParties", { side, ids, spec, tokens, ...extra }, user);

test("customers: the same place of supply and city for all selected; preview saves nothing; balance, name and code are never touched; undo", async () => {
  await withBooks(async () => {
    const [p1] = await seed();
    const ids = ["c1", "c2", "c3", "gone"];
    const spec = { placeId: p1.id, city: "Sharjah" };
    const p = await preview("customer", ids, spec);
    assert.equal(p.json.ok, true, JSON.stringify(p.json));
    assert.equal(p.json.value.needsPin, false);
    assert.deepEqual(p.json.value.summary, { total: 4, change: 3, same: 0, refused: 1 });
    assert.equal((await cust("c1")).city, "Ajman", "a preview saves nothing");
    assert.equal((await booksQuery("select count(*)::int as n from bulk_edit_runs"))[0].n, 0);
    const done = await apply("customer", ids, spec, p.json.value.tokens);
    assert.equal(done.json.ok, true, JSON.stringify(done.json));
    assert.equal(done.json.value.refused.length, 1);
    for (const id of ["c1", "c2", "c3"]) {
      const r = await cust(id);
      assert.equal(r.city, "Sharjah");
      assert.equal(r.place_of_supply_id, p1.id);
      assert.equal(Number(r.balance), 125.5);
    }
    assert.equal((await cust("c1")).name, "Alpha Trading");
    const runRow = (await booksQuery("select * from bulk_edit_runs"))[0];
    assert.equal(runRow.kind, "customers");
    assert.equal(Number(runRow.rows_changed), 3);
    assert.match(runRow.title, /Customers: place of supply .*city Sharjah/);
    assert.equal((await booksQuery("select count(*)::int as n from audit_logs where action = 'BULK_EDIT_CUSTOMERS'"))[0].n, 1);
    // a second identical run changes nothing
    const again = await preview("customer", ["c1", "c2", "c3"], spec);
    assert.deepEqual(again.json.value.summary, { total: 3, change: 0, same: 3, refused: 0 });
    // c2 is edited by hand after the bulk edit: undo leaves it alone and restores the others
    await booksQuery("update customers set city = 'Fujairah' where id = 'c2'");
    const wrongUndo = await run("bulk-edit.undoBulkRun", { runId: runRow.id });
    assert.equal(wrongUndo.json.ok, false, "the items undo refuses a customers run");
    const undo = await run("bulk-edit-parties.undoBulkPartyRun", { runId: runRow.id });
    assert.equal(undo.json.ok, true, JSON.stringify(undo.json));
    assert.equal(undo.json.value.restored, 2);
    assert.equal(undo.json.value.refused.length, 1);
    assert.equal((await cust("c1")).city, "Ajman");
    assert.equal((await cust("c1")).place_of_supply_id, null);
    assert.equal((await cust("c2")).city, "Fujairah");
    assert.equal((await cust("c3")).city, "Dubai");
    const twice = await run("bulk-edit-parties.undoBulkPartyRun", { runId: runRow.id });
    assert.equal(twice.json.ok, false);
    assert.match(JSON.stringify(twice.json), /already undone/);
  });
});

test("status needs the Hi-Sec PIN; a row changed since the preview is refused; bad values are refused before anything is saved", async () => {
  await withBooks(async () => {
    await seed();
    const p = await preview("customer", ["c1", "c2"], { active: false });
    assert.equal(p.json.value.needsPin, true);
    const noPin = await apply("customer", ["c1", "c2"], { active: false }, p.json.value.tokens);
    assert.equal(noPin.json.ok, false);
    assert.equal((await cust("c1")).is_active, true);
    await booksQuery("update customers set city = 'Changed' where id = 'c2'"); // someone else edits c2 after the preview
    const done = await apply("customer", ["c1", "c2"], { active: false }, p.json.value.tokens, { hiSecPin: PIN });
    assert.equal(done.json.ok, true, JSON.stringify(done.json));
    assert.equal((await cust("c1")).is_active, false);
    assert.equal((await cust("c2")).is_active, true, "the stale row is left alone");
    assert.match(done.json.value.refused[0].reason, /since the preview/);
    for (const [spec, words] of [[{}, /at least one field/], [{ city: "  " }, /Enter the city/], [{ placeId: "no-such-place" }, /not available/], [{ active: "yes" }, /Active or Inactive/]]) {
      const r = await preview("customer", ["c1"], spec);
      assert.equal(r.json.ok, false, JSON.stringify(spec));
      assert.match(JSON.stringify(r.json), words);
    }
    const none = await preview("customer", [], { city: "A" });
    assert.match(JSON.stringify(none.json), /at least one row/);
    const badSide = await preview("items", ["c1"], { city: "A" });
    assert.equal(badSide.json.ok, false);
  });
});

test("vendors: city and status; WhatsApp options are refused for vendors and saved for customers", async () => {
  await withBooks(async () => {
    await seed();
    const wa = await preview("supplier", ["v1"], { whatsappEnabled: true });
    assert.equal(wa.json.ok, false);
    assert.match(JSON.stringify(wa.json), /customers only/);
    const p = await preview("supplier", ["v1", "v2"], { city: "Ajman" });
    assert.equal(p.json.ok, true, JSON.stringify(p.json));
    const done = await apply("supplier", ["v1", "v2"], { city: "Ajman" }, p.json.value.tokens);
    assert.equal(done.json.ok, true, JSON.stringify(done.json));
    assert.equal((await vend("v1")).city, "Ajman");
    assert.equal(Number((await vend("v1")).balance), 40);
    const runRow = (await booksQuery("select * from bulk_edit_runs where kind = 'suppliers'"))[0];
    assert.match(runRow.title, /^Vendors: city Ajman/);
    assert.equal((await booksQuery("select count(*)::int as n from audit_logs where action = 'BULK_EDIT_VENDORS'"))[0].n, 1);
    const cw = await preview("customer", ["c1"], { whatsappEnabled: true, whatsappAuto: true });
    assert.equal(cw.json.ok, true, JSON.stringify(cw.json));
    const cd = await apply("customer", ["c1"], { whatsappEnabled: true, whatsappAuto: true }, cw.json.value.tokens);
    assert.equal(cd.json.ok, true, JSON.stringify(cd.json));
    assert.equal((await cust("c1")).whatsapp_enabled, true);
    assert.equal((await cust("c1")).whatsapp_auto, true);
    const undo = await run("bulk-edit-parties.undoBulkPartyRun", { runId: runRow.id });
    assert.equal(undo.json.value.restored, 2);
    assert.equal((await vend("v1")).city, null);
  });
});

test("each one its own values: blank = unchanged, a bad entry refuses only that row", async () => {
  await withBooks(async () => {
    const [p1, p2] = await seed();
    const rowSpecs = { c1: { city: "Al Ain", placeId: p1.id }, c2: {}, c3: { placeId: "no-such-place" } };
    const ids = ["c1", "c2", "c3"];
    const p = await preview("customer", ids, undefined, "user-admin", { rowSpecs });
    assert.equal(p.json.ok, true, JSON.stringify(p.json));
    assert.deepEqual(p.json.value.summary, { total: 3, change: 1, same: 1, refused: 1 });
    const done = await apply("customer", ids, undefined, p.json.value.tokens, { rowSpecs });
    assert.equal(done.json.ok, true, JSON.stringify(done.json));
    assert.equal((await cust("c1")).city, "Al Ain");
    assert.equal((await cust("c1")).place_of_supply_id, p1.id);
    assert.equal((await cust("c2")).city, null);
    assert.equal((await cust("c3")).place_of_supply_id, null);
    const stored = JSON.parse((await booksQuery("select spec from bulk_edit_runs"))[0].spec);
    assert.equal(stored.perRow, true);
    assert.deepEqual([...stored.fields].sort(), ["city", "place"]);
    const empty = await preview("customer", ["c2"], undefined, "user-admin", { rowSpecs: { c2: {} } });
    assert.equal(empty.json.ok, false);
    assert.match(JSON.stringify(empty.json), /at least one value/);
    assert.ok(p2.id);
  });
});

test("permissions: the Bulk edit tick and the edit right of that list are both needed; the history shows only the lists a user may edit", async () => {
  await withBooks(async () => {
    await seed();
    // 'limited' may edit customers but has the Bulk edit tick taken away
    const noTick = await preview("customer", ["c1"], { city: "A" }, "user-limited");
    assert.equal(noTick.json.ok, false);
    assert.match(JSON.stringify(noTick.json), /Bulk edit permission/);
    // 'custonly' has the tick by role default, may edit customers, not vendors
    const ok = await preview("customer", ["c1"], { city: "A" }, "user-custonly");
    assert.equal(ok.json.ok, true, JSON.stringify(ok.json));
    const vendNo = await preview("supplier", ["v1"], { city: "A" }, "user-custonly");
    assert.equal(vendNo.json.ok, false);
    const applyNo = await apply("supplier", ["v1"], { city: "A" }, {}, {}, "user-custonly");
    assert.equal(applyNo.json.ok, false);
    assert.equal((await vend("v1")).city, null);
    // admin makes one run of each kind
    const pc = await preview("customer", ["c1"], { city: "B" });
    await apply("customer", ["c1"], { city: "B" }, pc.json.value.tokens);
    const pv = await preview("supplier", ["v1"], { city: "B" });
    const dv = await apply("supplier", ["v1"], { city: "B" }, pv.json.value.tokens);
    const mine = await run("bulk-edit.listBulkRuns", {}, "user-custonly", "GET");
    assert.equal(mine.json.ok, true, JSON.stringify(mine.json));
    assert.deepEqual(mine.json.value.map((r) => r.kind), ["customers"]);
    const all = await run("bulk-edit.listBulkRuns", {}, "user-admin", "GET");
    assert.deepEqual(all.json.value.map((r) => r.kind).sort(), ["customers", "suppliers"]);
    const undoNo = await run("bulk-edit-parties.undoBulkPartyRun", { runId: dv.json.value.runId }, "user-custonly");
    assert.equal(undoNo.json.ok, false);
    assert.equal((await vend("v1")).city, "B");
  });
});
