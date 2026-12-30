// Fix 319: Print preview "Delivery note": the server makes the delivery note once, reuses it, refreshes its lines when the invoice changed, refuses cancelled invoices and staff without the right.
// Real books server, real bundle.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix319-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix319-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    const limited = JSON.stringify({ deliveryNotes: { view: true, add: false, edit: false, delete: false }, invoices: { view: true } });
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



async function seed() {
  await booksQuery("insert into customers (id, customer_code, name) values ('c1','C-1','Alpha')");
  await booksQuery("insert into invoices (id, invoice_no, invoice_date, customer_id, total_amount) values ('inv1','2026/102','2026-11-14','c1',1050)");
  await booksQuery("insert into invoice_items (id, invoice_id, description, quantity, unit_price, amount, sort_order) values ('l1','inv1','ANTISCALANT S888',4,190.48,761.9,0),('l2','inv1','FILTER SPUN',10,23.81,238.1,1)");
}
const ensure = (userId = "user-admin") => run("delivery.ensureDeliveryNote", { invoiceId: "inv1" }, userId);
const notes = async () => booksQuery("select id, do_no from delivery_notes where invoice_id = 'inv1'");
const lines = async (id) => booksQuery("select description, quantity from delivery_note_items where delivery_note_id = $1 order by sort_order", [id]);

test("one delivery note per invoice: made once, then reused", async () => {
  await withBooks(async () => {
    await seed();
    const a = await ensure();
    assert.equal(a.json.ok, true, JSON.stringify(a.json));
    assert.equal(a.json.value.created, true);
    assert.equal(a.json.value.doNo, "DO-2026/102");
    const b = await ensure();
    assert.equal(b.json.value.id, a.json.value.id);
    assert.equal(b.json.value.created, false);
    assert.equal(b.json.value.refreshed, false);
    assert.equal((await notes()).length, 1);
    assert.deepEqual((await lines(a.json.value.id)).map((r) => [r.description, Number(r.quantity)]), [["ANTISCALANT S888", 4], ["FILTER SPUN", 10]]);
    const adds = await booksQuery("select count(*)::int as n from audit_logs where action = 'ADD_DELIVERY_NOTE'");
    assert.equal(adds[0].n, 1);
  });
});

test("invoice changed after the delivery note: its lines follow the invoice, audited", async () => {
  await withBooks(async () => {
    await seed();
    const a = await ensure();
    await booksQuery("update invoice_items set quantity = 6 where id = 'l1'");
    await booksQuery("insert into invoice_items (id, invoice_id, description, quantity, sort_order) values ('l3','inv1','MG12 Cleaner',2,2)");
    const b = await ensure();
    assert.equal(b.json.value.id, a.json.value.id, "same delivery note, same number");
    assert.equal(b.json.value.refreshed, true);
    assert.deepEqual((await lines(a.json.value.id)).map((r) => [r.description, Number(r.quantity)]), [["ANTISCALANT S888", 6], ["FILTER SPUN", 10], ["MG12 Cleaner", 2]]);
    const upd = await booksQuery("select count(*)::int as n from audit_logs where action = 'UPDATE_DELIVERY_NOTE'");
    assert.equal(upd[0].n, 1);
    const c = await ensure();
    assert.equal(c.json.value.refreshed, false, "nothing changed: not written again");
  });
});

test("cancelled invoice and a user without the right get no delivery note", async () => {
  await withBooks(async () => {
    await seed();
    const denied = await ensure("user-limited");
    assert.notEqual(denied.json.ok, true, JSON.stringify(denied.json));
    assert.equal((await notes()).length, 0);
    await booksQuery("update invoices set status = 'CANCELLED' where id = 'inv1'");
    const r = await ensure();
    assert.notEqual(r.json.ok, true);
    assert.match(JSON.stringify(r.json), /cancelled: no delivery note/);
    assert.equal((await notes()).length, 0);
  });
});
