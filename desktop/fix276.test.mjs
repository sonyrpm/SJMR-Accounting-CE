// Fix 276: bulk edit of items (HS code, category, selling price, minimum stock, status): preview, apply, undo. Real books server, real bundle.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix276-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix276-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    const limited = JSON.stringify({ inventory: { view: true }, customers: { view: true, edit: false }, vendors: { view: true, edit: false } }); // Fix 282: the history also covers customers and vendors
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



import { hashPassword } from "../src/lib/password.ts";

const PIN = "4321";
async function seed() {
  await booksQuery("alter table settings add column if not exists hi_sec_pin text");
  await booksQuery("update settings set hi_sec_pin = $1 where id = 'company'", [await hashPassword(PIN)]);
  await booksQuery("insert into inventory_categories (id, name, prefix) values ('cat-chem','Chemicals','CHM'),('cat-filt','Filters','FLT'),('cat-off','Retired','OFF')");
  await booksQuery("update inventory_categories set is_active = false where id = 'cat-off'");
  const items = [
    ["i1", "CHM-0001", "Sodium Hypochlorite", "cat-chem", 18, 2, "INVENTORY", false, null],
    ["i2", "CHM-0002", "Poly Aluminium Chloride", "cat-chem", 9.5, 0, "INVENTORY", false, "282810"],
    ["i3", "FLT-0001", "Cartridge Filter", "cat-filt", 35, 5, "INVENTORY", false, null],
    ["i4", "SRV-0001", "Dosing service", "cat-chem", 250, 0, "SERVICE", true, null],
    ["i5", "FLT-0002", "Cheap part", "cat-filt", 0.4, 0, "INVENTORY", false, null],
  ];
  for (const [id, code, name, cat, price, min, kind, svc, hs] of items) {
    await booksQuery(
      "insert into items (id, code, name, category_id, unit_price, min_stock, item_kind, is_service, hsn_code, unit, purchase_description) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'NOS',$3)",
      [id, code, name, cat, price, min, kind, svc, hs],
    );
  }
}
const itemRow = async (id) => (await booksQuery("select * from items where id = $1", [id]))[0];
const preview = (ids, spec, user = "user-admin") => run("bulk-edit.previewBulkItems", { ids, spec }, user, "GET");
const apply = (ids, spec, tokens, extra = {}, user = "user-admin") => run("bulk-edit.applyBulkItems", { ids, spec, tokens, ...extra }, user);
const einvoice = (on) => booksQuery("update settings set einvoice_enabled = $1 where id = 'company'", [on]);
const ALL = ["i1", "i2", "i3", "i4", "i5"];

test("preview saves nothing, and a company that does not use an item tax code is told so", async () => {
  await withBooks(async () => {
    await seed();
    await einvoice(false);
    const off = await preview(ALL, { hs: "282890" });
    assert.equal(off.json.ok, false);
    assert.match(JSON.stringify(off.json), /does not use an item tax code/);
    await einvoice(true);
    const p = await preview(ALL, { hs: "2828 90", price: { mode: "increase", value: 5 } });
    assert.equal(p.json.ok, true, JSON.stringify(p.json));
    const v = p.json.value;
    assert.equal(v.needsPin, true);
    assert.deepEqual(v.summary, { total: 5, change: 4, same: 0, refused: 1 });
    const svc = v.rows.find((r) => r.id === "i4");
    assert.equal(svc.status, "refused");
    assert.match(svc.reason, /service code/);
    assert.equal(v.rows.find((r) => r.id === "i1").changes.find((c) => c.field === "price").after, "18.90");
    assert.equal((await itemRow("i1")).unit_price, 18, "nothing was saved");
    assert.equal((await booksQuery("select count(*)::int as n from bulk_edit_runs"))[0].n, 0);
  });
});

test("apply changes the valid rows in one run, leaves refused rows alone, keeps the code, audits, and undo puts everything back", async () => {
  await withBooks(async () => {
    await seed();
    await einvoice(true);
    const spec = { hs: "2828 90", categoryId: "cat-filt", price: { mode: "increase", value: 5 }, minStock: 3 };
    const p = await preview(ALL, spec);
    assert.equal(p.json.ok, true, JSON.stringify(p.json));
    const noPin = await apply(ALL, spec, p.json.value.tokens);
    assert.equal(noPin.json.ok, false);
    assert.match(JSON.stringify(noPin.json), /PIN|Hi-Sec/i);
    assert.equal((await itemRow("i1")).unit_price, 18, "a refused PIN changes nothing");
    const done = await apply(ALL, spec, p.json.value.tokens, { hiSecPin: PIN });
    assert.equal(done.json.ok, true, JSON.stringify(done.json));
    assert.deepEqual(done.json.value.summary, { total: 5, change: 4, same: 0, refused: 1 });
    const a = await itemRow("i1");
    assert.equal(a.hsn_code, "282890");
    assert.equal(a.category_id, "cat-filt");
    assert.equal(a.code, "CHM-0001", "the code does not follow the category");
    assert.equal(Number(a.unit_price), 18.9);
    assert.equal(Number(a.min_stock), 3);
    assert.equal(Number((await itemRow("i5")).unit_price), 0.42);
    const svc = await itemRow("i4");
    assert.equal(svc.hsn_code, null, "the service stays as it was");
    assert.equal(Number(svc.unit_price), 250);
    const runs = await booksQuery("select * from bulk_edit_runs");
    assert.equal(runs.length, 1);
    assert.equal(Number(runs[0].rows_changed), 4);
    assert.equal(JSON.parse(runs[0].snapshot).length, 4);
    const audit = await booksQuery("select action, notes from audit_logs where action = 'BULK_EDIT_ITEMS'");
    assert.equal(audit.length, 1);
    // history, then undo
    const list = await run("bulk-edit.listBulkRuns", {}, "user-admin", "GET");
    assert.equal(list.json.value[0].rowsChanged, 4);
    assert.equal(list.json.value[0].needsPin, true);
    const undo = await run("bulk-edit.undoBulkRun", { runId: runs[0].id, hiSecPin: PIN });
    assert.equal(undo.json.ok, true, JSON.stringify(undo.json));
    assert.equal(undo.json.value.restored, 4);
    const back = await itemRow("i1");
    assert.equal(back.hsn_code, null);
    assert.equal(back.category_id, "cat-chem");
    assert.equal(Number(back.unit_price), 18);
    assert.equal(Number(back.min_stock), 2);
    assert.equal((await itemRow("i2")).hsn_code, "282810", "an old code comes back");
    const twice = await run("bulk-edit.undoBulkRun", { runId: runs[0].id, hiSecPin: PIN });
    assert.equal(twice.json.ok, false);
    assert.match(JSON.stringify(twice.json), /already undone/);
  });
});

test("a row edited since the preview is refused, and a row edited after the bulk edit is not undone", async () => {
  await withBooks(async () => {
    await seed();
    await einvoice(true);
    const spec = { minStock: 9 };
    const p = await preview(["i1", "i3"], spec);
    await booksQuery("update items set unit_price = 20 where id = 'i3'"); // someone saved a price after the preview
    const done = await apply(["i1", "i3"], spec, p.json.value.tokens);
    assert.equal(done.json.ok, true, JSON.stringify(done.json));
    assert.equal(done.json.value.refused.length, 1);
    assert.match(done.json.value.refused[0].reason, /someone else/);
    assert.equal(Number((await itemRow("i1")).min_stock), 9);
    assert.equal(Number((await itemRow("i3")).min_stock), 5, "the stale row stayed as it was");
    await booksQuery("update items set min_stock = 4 where id = 'i1'");
    const runId = (await booksQuery("select id from bulk_edit_runs"))[0].id;
    const undo = await run("bulk-edit.undoBulkRun", { runId });
    assert.equal(undo.json.ok, true, JSON.stringify(undo.json));
    assert.equal(undo.json.value.restored, 0);
    assert.match(undo.json.value.refused[0].reason, /minimum stock was changed again/);
    assert.equal(Number((await itemRow("i1")).min_stock), 4, "the later edit is kept");
  });
});

test("price rules: below zero is refused for that row, inactive category and bad numbers are refused, a bad HS code names the reason", async () => {
  await withBooks(async () => {
    await seed();
    await einvoice(true);
    const neg = await preview(["i1", "i5"], { price: { mode: "add", value: -1 } });
    assert.equal(neg.json.value.rows.find((r) => r.id === "i5").status, "refused");
    assert.match(neg.json.value.rows.find((r) => r.id === "i5").reason, /below 0/);
    assert.equal(neg.json.value.rows.find((r) => r.id === "i1").changes[0].after, "17.00");
    const cat = await preview(["i1"], { categoryId: "cat-off" });
    assert.equal(cat.json.ok, false);
    assert.match(JSON.stringify(cat.json), /not available/);
    const bad = await preview(["i1"], { price: { mode: "decrease", value: 100 } });
    assert.equal(bad.json.ok, false);
    const hs = await preview(["i1", "i3"], { hs: "12AB" });
    assert.equal(hs.json.value.summary.refused, 2);
    assert.match(hs.json.value.rows[0].reason, /4 to 10 digits/);
    const none = await preview(["i1"], {});
    assert.equal(none.json.ok, false);
    assert.match(JSON.stringify(none.json), /at least one field/);
    const tooMany = await preview(Array.from({ length: 2001 }, (_, n) => `x${n}`), { minStock: 1 });
    assert.equal(tooMany.json.ok, false);
    assert.match(JSON.stringify(tooMany.json), /at most 2000/);
  });
});

test("a user without the inventory edit permission cannot preview, apply or undo", async () => {
  await withBooks(async () => {
    await seed();
    await einvoice(true);
    for (const [name, data, method] of [["previewBulkItems", { ids: ["i1"], spec: { minStock: 1 } }, "GET"], ["applyBulkItems", { ids: ["i1"], spec: { minStock: 1 }, tokens: {} }, "POST"], ["listBulkRuns", {}, "GET"], ["undoBulkRun", { runId: "x" }, "POST"]]) {
      const r = await run(`bulk-edit.${name}`, data, "user-limited", method);
      assert.equal(r.json.ok, false, name);
    }
    assert.equal(Number((await itemRow("i1")).min_stock), 2);
  });
});

test("each item its own values: blank = unchanged, a bad entry refuses only that row, the PIN rule follows the fields used, undo works", async () => {
  await withBooks(async () => {
    await seed();
    await einvoice(true);
    const rowSpecs = {
      i1: { price: { mode: "set", value: 20 }, hs: "2828 90" },
      i2: { price: { mode: "set", value: 11.25 } },
      i3: { minStock: 8 },
      i5: { hs: "12AB", minStock: 1 },
    };
    const ids = ["i1", "i2", "i3", "i5"];
    const p = await run("bulk-edit.previewBulkItems", { ids, rowSpecs }, "user-admin", "GET");
    assert.equal(p.json.ok, true, JSON.stringify(p.json));
    assert.equal(p.json.value.needsPin, true);
    assert.deepEqual(p.json.value.summary, { total: 4, change: 3, same: 0, refused: 1 });
    assert.match(p.json.value.rows.find((r) => r.id === "i5").reason, /4 to 10 digits/);
    const noPin = await apply(ids, undefined, p.json.value.tokens, { rowSpecs });
    assert.equal(noPin.json.ok, false);
    assert.equal(Number((await itemRow("i1")).unit_price), 18);
    const done = await apply(ids, undefined, p.json.value.tokens, { rowSpecs, hiSecPin: PIN });
    assert.equal(done.json.ok, true, JSON.stringify(done.json));
    assert.equal(done.json.value.summary.refused, 1);
    assert.equal(Number((await itemRow("i1")).unit_price), 20);
    assert.equal((await itemRow("i1")).hsn_code, "282890");
    assert.equal(Number((await itemRow("i2")).unit_price), 11.25);
    assert.equal((await itemRow("i2")).hsn_code, "282810", "a blank field is left alone");
    assert.equal(Number((await itemRow("i3")).min_stock), 8);
    assert.equal(Number((await itemRow("i5")).min_stock), 0, "the refused row is untouched");
    const run1 = (await booksQuery("select * from bulk_edit_runs"))[0];
    const stored = JSON.parse(run1.spec);
    assert.equal(stored.perRow, true);
    assert.deepEqual([...stored.fields].sort(), ["hs", "minStock", "price"]);
    assert.match(run1.title, /each item its own/);
    const list = await run("bulk-edit.listBulkRuns", {}, "user-admin", "GET");
    assert.equal(list.json.value[0].needsPin, true);
    const undo = await run("bulk-edit.undoBulkRun", { runId: run1.id, hiSecPin: PIN });
    assert.equal(undo.json.value.restored, 3);
    assert.equal(Number((await itemRow("i2")).unit_price), 9.5);
    assert.equal(Number((await itemRow("i3")).min_stock), 5);
    // minimum stock only: no PIN
    const p2 = await run("bulk-edit.previewBulkItems", { ids: ["i3"], rowSpecs: { i3: { minStock: 2 } } }, "user-admin", "GET");
    assert.equal(p2.json.value.needsPin, false);
    const d2 = await apply(["i3"], undefined, p2.json.value.tokens, { rowSpecs: { i3: { minStock: 2 } } });
    assert.equal(d2.json.ok, true, JSON.stringify(d2.json));
    const empty = await run("bulk-edit.previewBulkItems", { ids: ["i3"], rowSpecs: { i3: {} } }, "user-admin", "GET");
    assert.equal(empty.json.ok, false);
    assert.match(JSON.stringify(empty.json), /at least one value/);
  });
});
