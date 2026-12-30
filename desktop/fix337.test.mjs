// Fix 337: each user's own signature (company switch, picture file on the main PC, printed signature = creator's), and pictures are not in a backup. Real books server
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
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
  return { method, headers, socket: { remoteAddress: ip }, on(event, fn) { if (event === "data" && method === "POST") fn(Buffer.from(JSON.stringify(body))); if (event === "end") fn(); return this; } };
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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix337-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);

// A tiny real PNG (one pixel) made without outside files; a second one so two users differ.
function crc32(buf) { let c, crc = ~0; for (let i = 0; i < buf.length; i++) { c = (crc ^ buf[i]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return ~crc >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); }
function png(r, g, b) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.from([0, r, g, b]);
  const bytes = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  return `data:image/png;base64,${bytes.toString("base64")}`;
}
const PIC_A = png(200, 0, 0);
const PIC_B = png(0, 0, 200);
const COMPANY_SIGN = png(0, 200, 0);

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix337-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    await booksQuery("update settings set signature_url = $1, signature_size_pt = 70 where id = 'company'", [COMPANY_SIGN]);
    const perms = JSON.stringify({ quotations: { view: true, add: true, edit: true }, customers: { view: true }, users: { view: false, edit: false } });
    for (const [id, user, name, role] of [["s-admin", "admin", "Admin", "ADMIN"], ["s-ann", "ann", "Ann", "ACCOUNTANT"], ["s-bob", "bob", "Bob", "ACCOUNTANT"]]) {
      await booksQuery(
        "insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$4,$5,$6,true,$7)",
        [id, `user-${user}`, user, name, role, role === "ADMIN" ? "{}" : perms, "plain$x"],
      );
    }
    await booksQuery("insert into customers (id, customer_code, name, balance) values ('c1','C001','Alpha Trading',0)");
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const printSettings = async (kind, id, user = "user-admin") => {
  const r = await run("sales.getPrintDoc", { kind, id }, user, "GET");
  assert.equal(r.json.ok, true, JSON.stringify(r.json));
  return r.json.value.settings;
};
async function makeQuotation(user) {
  const r = await run("quotes.saveQuotation", { quotation: undefined, customerId: "c1", quotationDate: "2026-11-01", items: [{ description: "Work", quantity: 1, unitPrice: 100 }] }, user);
  assert.equal(r.json.ok, true, JSON.stringify(r.json));
  return r.json.value.id;
}

test("switch off: nothing changes, every document prints the company signature", async () => {
  await withBooks(async () => {
    const id = await makeQuotation("user-ann");
    assert.ok(id, "a quotation was saved");
    const s = await printSettings("quotation", id);
    assert.equal(s.signature_url, COMPANY_SIGN);
    const mine = await run("user-signature.getMySignature", {}, "user-ann", "GET");
    assert.equal(mine.json.value.enabled, false);
    const save = await run("user-signature.saveMySignature", { data: PIC_A }, "user-ann");
    assert.equal(save.json.ok, false, "saving is refused while the company switch is off");
  });
});

test("switch on: the document carries its creator's signature, size and position; others keep the company one", async () => {
  await withBooks(async (root) => {
    await booksQuery("update settings set user_signatures = true where id = 'company'");
    const annDoc = await makeQuotation("user-ann");
    const bobDoc = await makeQuotation("user-bob");
    assert.equal((await booksQuery("select user_id from document_creators where doc_id = $1", [annDoc]))[0].user_id, "s-ann");
    assert.equal((await run("user-signature.saveMySignature", { data: PIC_A, size: 40, offsetX: 5, offsetY: -3 }, "user-ann")).json.ok, true);
    // Bob printed Ann's document: Ann's signature, not Bob's and not the company's
    const a = await printSettings("quotation", annDoc, "user-bob");
    assert.equal(a.signature_url, PIC_A);
    assert.equal(a.signature_size_pt, 40);
    assert.equal(a.signature_offset_pt, 5);
    assert.equal(a.signature_offset_y_pt, -3);
    // Bob has no signature: his document prints the company signature
    const b = await printSettings("quotation", bobDoc, "user-ann");
    assert.equal(b.signature_url, COMPANY_SIGN);
    assert.equal(b.signature_size_pt, 70);
    // the books keep only the file name; the picture is a file in the Pictures folder
    const file = String((await booksQuery("select signature_file from staff_users where id = 's-ann'"))[0].signature_file);
    assert.match(file, /^[a-f0-9]{64}\.png$/);
    assert.equal(JSON.stringify(await booksQuery("select * from staff_users where id = 's-ann'")).includes("data:image"), false);
    const folder = String((await booksQuery("select ro_picture_folder from settings where id = 'company'"))[0].ro_picture_folder);
    assert.equal(fs.existsSync(path.join(root, "Pictures", folder, file)), true);
    // an edit by someone else never changes the creator
    await run("quotes.saveQuotation", { id: annDoc, customerId: "c1", quotationDate: "2026-11-01", items: [{ description: "Work", quantity: 2, unitPrice: 100 }] }, "user-bob");
    assert.equal((await booksQuery("select user_id from document_creators where doc_id = $1", [annDoc]))[0].user_id, "s-ann");
    // each user separate: Bob adds his own
    await run("user-signature.saveMySignature", { data: PIC_B }, "user-bob");
    assert.equal((await printSettings("quotation", bobDoc, "user-ann")).signature_url, PIC_B);
    assert.equal((await printSettings("quotation", annDoc, "user-ann")).signature_url, PIC_A);
  });
});

test("a missing picture file or a removed signature falls back to the company signature; a user cannot touch another user's", async () => {
  await withBooks(async (root) => {
    await booksQuery("update settings set user_signatures = true where id = 'company'");
    const doc = await makeQuotation("user-ann");
    await run("user-signature.saveMySignature", { data: PIC_A }, "user-ann");
    const folder = String((await booksQuery("select ro_picture_folder from settings where id = 'company'"))[0].ro_picture_folder);
    const file = String((await booksQuery("select signature_file from staff_users where id = 's-ann'"))[0].signature_file);
    fs.rmSync(path.join(root, "Pictures", folder, file));
    assert.equal((await printSettings("quotation", doc)).signature_url, COMPANY_SIGN, "a missing file never blocks printing");
    // Bob cannot clear Ann's; an administrator can
    assert.equal((await run("user-signature.clearUserSignature", { userId: "s-ann" }, "user-bob")).json.ok, false);
    assert.notEqual((await booksQuery("select signature_file from staff_users where id = 's-ann'"))[0].signature_file, null);
    await run("user-signature.clearUserSignature", { userId: "s-ann" }, "user-admin");
    assert.equal((await booksQuery("select signature_file from staff_users where id = 's-ann'"))[0].signature_file, null);
    await run("user-signature.saveMySignature", { data: PIC_B }, "user-bob");
    await run("user-signature.removeMySignature", {}, "user-bob");
    assert.equal((await booksQuery("select signature_file from staff_users where id = 's-bob'"))[0].signature_file, null);
  });
});

test("bad pictures are refused", async () => {
  await withBooks(async () => {
    await booksQuery("update settings set user_signatures = true where id = 'company'");
    for (const bad of ["data:image/png;base64,aGVsbG8=", "data:text/html;base64,PGI+", "not a picture"]) {
      const r = await run("user-signature.saveMySignature", { data: bad }, "user-ann");
      assert.equal(r.json.ok, false, bad.slice(0, 20));
    }
    assert.equal((await booksQuery("select signature_file from staff_users where id = 's-ann'"))[0].signature_file, null);
  });
});

test("backup keeps no picture, only the file name; a restore never needs the picture", async () => {
  await withBooks(async (root) => {
    await booksQuery("update settings set user_signatures = true where id = 'company'");
    await run("user-signature.saveMySignature", { data: PIC_A }, "user-ann");
    const exported = await run("books-admin.booksExport", {}, "user-admin", "GET");
    assert.equal(exported.json.ok, true, JSON.stringify(exported.json).slice(0, 300));
    const file = exported.json.value;
    assert.equal(file.ro_pictures, undefined, "no picture inside the backup");
    assert.equal(JSON.stringify(file.tables.staff_users).includes("data:image"), false);
    assert.ok(file.tables.document_creators, "the creator record is part of the backup");
    // delete the Pictures folder: export and restore still work, the signature just falls back
    fs.rmSync(path.join(root, "Pictures"), { recursive: true, force: true });
    const again = await run("books-admin.booksExport", {}, "user-admin", "GET");
    assert.equal(again.json.ok, true, "the backup still works without the Pictures folder");
    const restored = await run("books-admin.booksRestore", { file }, "user-admin");
    assert.equal(restored.json.ok, true, JSON.stringify(restored.json).slice(0, 300));
  });
});

function booksSql() {
  const sql = async () => [];
  sql.query = (text, params = []) => booksQuery(text, params || []);
  sql.lanBooks = true;
  return sql;
}
// Fix 785: while the company switch is on, a receipt or payment voucher made by a user with no picture of their own prints no picture at all.
test("Fix 785: receipts and payment vouchers carry only their creator's picture, none when the creator has none", async () => {
  await withBooks(async () => {
    await booksQuery("update settings set user_signatures = true where id = 'company'");
    const auth = await import("../src/lib/ensure-auth.ts");
    await auth.seedCoa(booksSql());
    await booksQuery("insert into accounts(id,code,name,type,account_kind) values('cash1','1002','Cash On Hand','ASSET','cash') on conflict do nothing");
    await booksQuery("update customers set balance = 100000 where id = 'c1'");
    await booksQuery("insert into suppliers (id, supplier_code, name, balance) values ('v1','V001','Vendor One',100000)");
    const rec = await run("sales.saveReceipt", { customerId: "c1", receiptDate: "2026-12-01", amount: 50, paymentMethod: "CASH", cashAccount: "1002", allocations: [] });
    assert.equal(rec.json.ok, true, JSON.stringify(rec.json));
    const pay = await run("purchases.saveVendorPayment", { supplierId: "v1", paymentDate: "2026-12-01", amount: 50, paymentMethod: "CASH", cashAccount: "1002", allocations: [] });
    assert.equal(pay.json.ok, true, JSON.stringify(pay.json));
    const quote = await makeQuotation("user-admin");
    // the admin has no picture: vouchers print none, other documents keep the company picture
    assert.equal((await printSettings("receipt", rec.json.value.id)).signature_url, null);
    assert.equal((await printSettings("payment", pay.json.value.id)).signature_url, null);
    assert.equal((await printSettings("quotation", quote)).signature_url, COMPANY_SIGN);
    // once the admin has a picture, the vouchers carry it
    assert.equal((await run("user-signature.saveMySignature", { data: PIC_A }, "user-admin")).json.ok, true);
    assert.equal((await printSettings("receipt", rec.json.value.id)).signature_url, PIC_A);
    assert.equal((await printSettings("payment", pay.json.value.id)).signature_url, PIC_A);
    // switch off: the company picture again
    await booksQuery("update settings set user_signatures = false where id = 'company'");
    assert.equal((await printSettings("receipt", rec.json.value.id)).signature_url, COMPANY_SIGN);
  });
});
