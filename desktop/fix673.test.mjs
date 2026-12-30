// Fix 673: the PAID stamp date = the date of the last receipt that settled the invoice, read by the real print action; the company default of the stamp.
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix673-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix673-"));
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
  const inv = (id, no, date, status, paid, balance) => booksQuery(
    "insert into invoices (id, invoice_no, invoice_date, customer_id, total_amount, paid_amount, balance, status) values ($1,$2,$3,'c1',1050,$4,$5,$6)", [id, no, date, paid, balance, status]);
  await inv("paid2", "2026/201", "2026-11-01", "PAID", 1050, 0);
  await inv("atsale", "2026/202", "2026-11-05", "PAID", 1050, 0);
  await inv("open", "2026/203", "2026-11-06", "UNPAID", 0, 1050);
  const rec = (id, no, date, status) => booksQuery("insert into receipts (id, receipt_no, receipt_date, customer_id, amount, pdc_status) values ($1,$2,$3,'c1',500,$4)", [id, no, date, status]);
  await rec("r1", "RV-1", "2026-11-10", "");
  await rec("r2", "RV-2", "2026-11-18", "");
  await rec("r3", "RV-3", "2026-11-25", "BOUNCED");
  for (const [id, r] of [["a1", "r1"], ["a2", "r2"], ["a3", "r3"]]) {
    await booksQuery("insert into receipt_allocations (id, receipt_id, invoice_id, amount, paid_effect) values ($1,$2,'paid2',500,500)", [id, r]);
  }
}
const printed = async (id) => (await run("sales.getPrintDoc", { kind: "invoice", id }, "user-admin", "GET")).json.value.doc;

test("Fix 673: the paid date is the last receipt that counts; paid at the sale uses the invoice date; unpaid has none", async () => {
  await withBooks(async () => {
    await seed();
    assert.equal((await printed("paid2")).paidOn, "2026-11-18", "last good receipt, the bounced one of 25 Nov does not count");
    assert.equal((await printed("atsale")).paidOn, "2026-11-05");
    assert.equal((await printed("open")).paidOn, undefined);
  });
});

test("Fix 673: a new company starts with the stamp hidden, an existing company keeps NULL (stamp shown)", async () => {
  await withBooks(async () => {
    const before = (await booksQuery("select paid_stamp_on from settings where id = 'company'"))[0];
    assert.equal(before.paid_stamp_on, null, "books made before this fix read NULL = shown");
    const auth = await import(pathToFileURL(path.join(repo, "src/lib/ensure-auth.ts")).href);
    const sql = Object.assign(async () => [], { query: (text, params) => booksQuery(text, params) });
    await auth.applyNewCompanyDefaults(sql);
    assert.equal((await booksQuery("select paid_stamp_on from settings where id = 'company'"))[0].paid_stamp_on, false);
  });
});
