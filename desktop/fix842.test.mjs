// Fix 842: petty cash duplicate check by expense account and the dashboard warning for months not posted (real books server).
// Petty cash account); expenses stay notes until the month is posted as ONE journal paid from the Petty cash account.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { closeBooks, booksQuery, handleBooksRequest, initBooks, rememberLicense } from "./books-server.mjs";
import { writeMode } from "./server-fns-host.mjs";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";
import { hashPassword } from "../src/lib/password.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, "..");
const HOST_TOKEN = "host-token-test";
const trusted = { "x-sjmr-host-token": HOST_TOKEN };
const PIN = "2468";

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
  bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix842-bundle-"));
  await buildServerFns({ outDir: path.join(bundleDir, "server-fns") });
  process.env.SJMR_SERVER_FNS_DIR = bundleDir;
  return bundleDir;
}
const run = (name, data, userId = "user-admin", method = "POST") => call("/__desktop/fn", { name, method, data, userId }, trusted);
const ok = (r) => { assert.equal(r.status, 200, JSON.stringify(r.json)); return r.json.value; };
const refused = (r, re) => { assert.notEqual(r.status, 200, "should be refused"); if (re) assert.match(JSON.stringify(r.json), re); };

async function withBooks(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix842-"));
  const previous = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = HOST_TOKEN;
  try {
    await buildBundle();
    await initBooks(root);
    booksRoot = root;
    writeMode(root, "all");
    rememberLicense({ state: "active", canPost: true, maxClients: 5, maxCompanies: 5, modules: null });
    await booksQuery("insert into settings (id, company_name) values ('company', 'Test Co') on conflict (id) do nothing");
    await booksQuery("alter table settings add column if not exists hi_sec_pin text");
    await booksQuery("update settings set hi_sec_pin = $1, coh_enabled = true, coh_xlsx_path = $2 where id = 'company'", [await hashPassword(PIN), path.join(os.tmpdir(), "x.xlsx")]);
    for (const [id, user, name, role, perms] of [
      ["s-admin", "admin", "Admin", "ADMIN", "{}"],
      ["s-poster", "poster", "Poster", "ADMIN", "{}"],
      ["s-viewer", "viewer", "Viewer", "VIEWER", "{}"],
    ]) {
      await booksQuery(`insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ($1,$2,$3,$4,$5,$6,true,$7)`, [id, `user-${user}`, user, name, role, perms, "plain$x"]);
    }
    for (const [id, code, name, type, kind] of [
      ["a1", "9101", "Cash on hand", "ASSET", "cash"], ["a2", "9102", "Bank current", "ASSET", "bank"], ["a3", "9103", "Petty cash", "ASSET", "cash"],
      ["eq1","9301","Opening equity","EQUITY",""],["inc1","9302","Cash overage","INCOME",""],
      ["e1", "9201", "Travel", "EXPENSE", ""], ["e2", "9202", "Vehicle fuel", "EXPENSE", ""], ["e3", "9203", "Vehicle washing", "EXPENSE", ""],
    ]) await booksQuery("insert into accounts(id,code,name,type,account_kind,is_active) values($1,$2,$3,$4,$5,true) on conflict do nothing", [id, code, name, type, kind || null]);
    await fn(root);
  } finally {
    await closeBooks();
    if (previous === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN;
    else process.env.SJMR_HOST_OPEN_TOKEN = previous;
    rememberLicense({ state: "none", canPost: false, maxClients: 0, maxCompanies: 0, modules: null });
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const monthBefore = (iso, n) => { const [y, m] = iso.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 - n, 1)); return d.toISOString().slice(0, 7); };

test("Fix 842: the duplicate warning compares the expense accounts too", async () => {
  await withBooks(async () => {
    ok(await run("petty-cash.savePettyAccount", { code: "9103" }));
    ok(await run("petty-cash.pettyControl", { action: "options", month: "2026-12", personId: "", options: { duplicates: true } }));
    const ali = ok(await run("petty-cash.savePettyPerson", { name: "Ali", opening: 1000 })).id;
    ok(await run("petty-cash.savePettyEntry", { personId: ali, date: "2026-12-05", kind: "PAID", amount: 50, lines: [{ code: "9201", amount: 50 }] }));
    // same amount, same day, no description, but another expense: not a duplicate any more
    ok(await run("petty-cash.savePettyEntry", { personId: ali, date: "2026-12-05", kind: "PAID", amount: 50, lines: [{ code: "9202", amount: 50 }] }));
    // the same expense again is still caught
    refused(await run("petty-cash.savePettyEntry", { personId: ali, date: "2026-12-05", kind: "PAID", amount: 50, lines: [{ code: "9201", amount: 50 }] }), /Possible duplicate/);
    // and the person can still confirm it is a separate payment
    ok(await run("petty-cash.savePettyEntry", { personId: ali, date: "2026-12-05", kind: "PAID", amount: 50, confirmed: true, lines: [{ code: "9201", amount: 50 }] }));
    // a different description makes it a separate expense
    ok(await run("petty-cash.savePettyEntry", { personId: ali, date: "2026-12-05", kind: "PAID", amount: 50, description: "Taxi to site", lines: [{ code: "9201", amount: 50 }] }));
    const rows = await booksQuery("select count(*)::int as n from petty_cash_entries where person_id = $1", [ali]);
    assert.equal(rows[0].n, 4);
  });
});

test("Fix 842: the dashboard names the oldest earlier month with petty cash expenses not posted", async () => {
  await withBooks(async () => {
    ok(await run("petty-cash.savePettyAccount", { code: "9103" }));
    const now = today();
    const older = monthBefore(now, 2), last = monthBefore(now, 1), current = now.slice(0, 7);
    const a = ok(await run("petty-cash.savePettyPerson", { name: "Ali", opening: 1000 })).id;
    const b = ok(await run("petty-cash.savePettyPerson", { name: "Bilal", opening: 1000 })).id;
    ok(await run("petty-cash.savePettyEntry", { personId: a, date: `${older}-10`, kind: "PAID", amount: 70, lines: [{ code: "9201", amount: 70 }] }));
    ok(await run("petty-cash.savePettyEntry", { personId: b, date: `${older}-11`, kind: "PAID", amount: 30, lines: [{ code: "9202", amount: 30 }] }));
    ok(await run("petty-cash.savePettyEntry", { personId: a, date: `${last}-03`, kind: "PAID", amount: 15, lines: [{ code: "9201", amount: 15 }] }));
    ok(await run("petty-cash.savePettyEntry", { personId: a, date: `${current}-01`, kind: "PAID", amount: 99, lines: [{ code: "9201", amount: 99 }] }));
    const stats = async () => ok(await run("dashboard.getDashboardStats", { items: [], attention: { days: 30 } }, "user-admin", "GET")).attention.warnings.find((w) => w.id === "petty_unposted");
    let w = await stats();
    assert.ok(w, "warning shown");
    assert.deepEqual([w.month, w.parties, w.amount, w.count], [older, 2, 100, 2], "oldest month, its people and amount; two months wait; this month not counted");
    // post the oldest month the way the screen does: its journal PETTY-YYYY-MM made in Journals
    ok(await run("ledger.saveJournal", { date: `${older}-28`, refNo: `PETTY-${older}`, narration: "Petty cash", lines: [{ code: "9201", debit: 70, credit: 0 }, { code: "9202", debit: 30, credit: 0 }, { code: "9103", debit: 0, credit: 100 }] }));
    w = await stats();
    assert.deepEqual([w.month, w.parties, w.amount, w.count], [last, 1, 15, 1]);
    ok(await run("ledger.saveJournal", { date: `${last}-28`, refNo: `PETTY-${last}`, narration: "Petty cash", lines: [{ code: "9201", debit: 15, credit: 0 }, { code: "9103", debit: 0, credit: 15 }] }));
    assert.equal(await stats(), undefined, "nothing waits any more");
  });
});
