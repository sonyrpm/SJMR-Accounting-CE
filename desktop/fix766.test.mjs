// Fix 766 / 768: the Simple receipt tick (print preview) is saved with the receipt, remembered on the customer, starts the customer's next receipt, kept by an edit, and reaches the print data.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix766-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
function booksSql() {
  const sql = async () => [];
  sql.query = (text, params = []) => booksQuery(text, params || []);
  sql.lanBooks = true;
  return sql;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix766-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    await booksQuery(
      `insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s-admin','user-admin','admin','Admin','ADMIN','{}',true,'plain$x'),('s-view','user-view','viewer','Viewer','VIEWER','{}',true,'plain$x')`,
    );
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
  const auth = await import("../src/lib/ensure-auth.ts");
  await auth.seedCoa(booksSql());
  await (await import("../src/lib/chart-migrate.ts")).ensureChartAccounts(booksSql());
  await auth.applyNewCompanyDefaults(booksSql());
  await booksQuery("insert into customers (id, customer_code, name) values ('c1','CA001','Al Noor Trading'),('c2','CA002','Other Co')");
  // enough open balance that no receipt here leaves a customer credit (the advance question is not under test)
  await booksQuery("update customers set balance = 100000");
  await booksQuery("insert into accounts(id,code,name,type,account_kind) values('cash1','1002','Cash On Hand','ASSET','cash') on conflict do nothing");
}
const base = { customerId: "c1", receiptDate: "2026-12-01", paymentMethod: "CASH", cashAccount: "1002", allocations: [] };
const save = (extra) => run("sales.saveReceipt", { ...base, ...extra });
const flags = async () => ({
  receipts: (await booksQuery("select receipt_no, simple_receipt from receipts order by receipt_no")).map((r) => r.simple_receipt),
  customer: (await booksQuery("select simple_receipt from customers where id = 'c1'"))[0].simple_receipt,
});

test("Fix 768: the preview tick is saved with the receipt, remembered on the customer and starts the next receipt", async () => {
  await withBooks(async () => {
    await seed();
    assert.deepEqual(await flags(), { receipts: [], customer: false });
    const first = await save({ amount: 1700, discountAmount: 100 });
    assert.equal(first.json.ok, true, JSON.stringify(first.json));
    assert.deepEqual(await flags(), { receipts: [false], customer: false }, "a new customer starts with the normal receipt");
    // the tick in the print preview
    const on = await run("sales.setReceiptSimple", { id: first.json.value.id, simple: true });
    assert.equal(on.json.ok, true, JSON.stringify(on.json));
    assert.deepEqual(await flags(), { receipts: [true], customer: true });
    const doc = await run("sales.getPrintDoc", { kind: "receipt", id: first.json.value.id }, "user-admin", "GET");
    assert.equal(doc.json.value.doc.simpleReceipt, true, "the print data carries it");
    const list = await run("masters.listCustomers", { q: "Noor" }, "user-admin", "GET");
    assert.equal(list.json.value[0].simple_receipt, true, "the customer row carries the start choice");
    const other = await run("masters.listCustomers", { q: "Other" }, "user-admin", "GET");
    assert.equal(other.json.value[0].simple_receipt, false);
    // the next receipt of that customer starts simple; one without a discount never does
    const next = await save({ amount: 900, discountAmount: 50 });
    assert.equal(next.json.ok, true, JSON.stringify(next.json));
    const plain = await save({ amount: 500, discountAmount: 0 });
    assert.equal(plain.json.ok, true, JSON.stringify(plain.json));
    assert.deepEqual(await flags(), { receipts: [true, true, false], customer: true });
    // the other customer is not touched
    const otherReceipt = await save({ customerId: "c2", amount: 300, discountAmount: 10 });
    assert.equal(otherReceipt.json.ok, true, JSON.stringify(otherReceipt.json));
    assert.deepEqual((await flags()).receipts, [true, true, false, false]);
    // untick on any receipt changes the customer's start choice
    const off = await run("sales.setReceiptSimple", { id: next.json.value.id, simple: false });
    assert.equal(off.json.ok, true, JSON.stringify(off.json));
    assert.deepEqual(await flags(), { receipts: [true, false, false, false], customer: false });
    const after = await save({ amount: 400, discountAmount: 20 });
    assert.equal(after.json.ok, true, JSON.stringify(after.json));
    assert.deepEqual((await flags()).receipts.at(-1), false);
    // an audit row names the change; nothing in the books moved
    const audit = await booksQuery("select count(*)::int as n from audit_logs where action = 'RECEIPT_SIMPLE_PRINT'");
    assert.equal(audit[0].n, 2);
  });
});

test("Fix 768: the preview tick refuses what it must", async () => {
  await withBooks(async () => {
    await seed();
    const withDisc = await save({ amount: 1700, discountAmount: 100 });
    const noDisc = await save({ amount: 500, discountAmount: 0 });
    const none = await run("sales.setReceiptSimple", { id: noDisc.json.value.id, simple: true });
    assert.equal(none.json.ok, false);
    assert.match(JSON.stringify(none.json), /no settlement discount/);
    const missing = await run("sales.setReceiptSimple", { id: "nope", simple: true });
    assert.equal(missing.json.ok, false);
    const viewer = await run("sales.setReceiptSimple", { id: withDisc.json.value.id, simple: true }, "user-view");
    assert.equal(viewer.json.ok, false, "a viewer cannot change it");
    assert.deepEqual(await flags(), { receipts: [false, false], customer: false });
    // the books are untouched by the choice
    const before = await booksQuery("select count(*)::int as n from vouchers");
    await run("sales.setReceiptSimple", { id: withDisc.json.value.id, simple: true });
    const afterCount = await booksQuery("select count(*)::int as n from vouchers");
    assert.equal(afterCount[0].n, before[0].n);
  });
});

test("Fix 766: an edit keeps the tick; the books are the same either way", async () => {
  await withBooks(async () => {
    await seed();
    const made = await save({ amount: 1700, discountAmount: 100 });
    const id = made.json.value.id;
    const tick = await run("sales.setReceiptSimple", { id, simple: true });
    assert.equal(tick.json.ok, true, JSON.stringify(tick.json));
    // notes-only change (no accounting change): the earlier choice stays
    const notes = await save({ id, amount: 1700, discountAmount: 100, notes: "changed" });
    assert.equal(notes.json.ok, true, JSON.stringify(notes.json));
    assert.deepEqual((await flags()).receipts, [true]);
    // accounting change without the tick: still simple
    const amount = await save({ id, amount: 1600, discountAmount: 100 });
    assert.equal(amount.json.ok, true, JSON.stringify(amount.json));
    assert.deepEqual((await flags()).receipts, [true]);
    // the discount removed: never simple
    const noDisc = await save({ id, amount: 1700, discountAmount: 0 });
    assert.equal(noDisc.json.ok, true, JSON.stringify(noDisc.json));
    assert.deepEqual((await flags()).receipts, [false]);
    // editing never changes the customer's remembered start choice
    assert.equal((await flags()).customer, true);
    // the journal is the normal one: cash 1,600 + discount 100 against the customer (1,700 settled)
    const lines = await booksQuery("select coalesce(sum(l.debit),0) as d, coalesce(sum(l.credit),0) as c from voucher_lines l join vouchers v on v.id = l.voucher_id where v.source_type = 'Receipt' and coalesce(v.reversed_by,'') = '' and coalesce(v.reversal_of,'') = ''");
    assert.equal(Number(lines[0].d), Number(lines[0].c));
  });
});

test("Fix 768: the print preview has the tick and the receipt screens do not", () => {
  const read = (f) => fs.readFileSync(path.join(repo, f), "utf8");
  for (const f of ["src/routes/_authed/receipts/new.tsx", "src/routes/_authed/receipts/$id.tsx"]) {
    const screen = read(f);
    assert.doesNotMatch(screen, /SimpleReceiptTick|simpleReceipt|setSimple/, f);
  }
  assert.equal(fs.existsSync(path.join(repo, "src/components/simple-receipt-tick.tsx")), false);
  const host = read("src/components/print-preview-host.tsx");
  assert.match(host, /<SimpleReceiptPreviewTick/);
  assert.match(host, /job\.kind === "receipt"/);
  assert.match(host, /plainDiscount\(receiptDoc\.discountAmount, .*\) > 0/);
  assert.match(read("src/components/simple-receipt-preview-tick.tsx"), /setReceiptSimple\(\{ data: \{ id: receiptId, simple: on \} \}\)/);
  assert.match(read("desktop/server-fns-manifest.mjs"), /"sales\.setReceiptSimple"/);
  assert.match(read("desktop/year-end-schema.mjs"), /array\['simple_receipt'\]/);
  const print = read("src/components/voucher-print.tsx");
  assert.match(print, /export function simpleVoucher/);
  assert.match(print, /label\("Total settlement", "إجمالي التسوية"\)/);
  assert.match(read("migrations/0145_simple_receipt.sql"), /receipts add column if not exists simple_receipt/);
  assert.match(read("src/lib/books-repair.ts"), /receipts add column if not exists simple_receipt/);
});
