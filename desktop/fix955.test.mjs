// Fix 955: the program stood still for seconds: the safety copy stopped the books while it was packed and never found a quiet moment,
// the PDF browser started while a new form was opening, and lists drew 300 rows before they answered a click.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { windowSessionHeaders } from "../scripts/test-window-session.mjs";
import { createEngine, enginePaths } from "./books-engine-client.mjs";
import { clearSnapshot, gzipFile, snapshotFile, writeFolderTar } from "./books-snapshot.mjs";
import { READ_NAMES, WRITE_NAMES } from "./server-fns-manifest.mjs";
import { closePdfBrowser, warmPdfBrowser } from "./print-office.mjs";
import { booksQuery, closeBooks, handleBooksRequest, initBooks, makeSafetyCopy, restoreSafetyCopyFile, USER_QUIET_MS, userQuietMs } from "./books-server.mjs";

const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const tempDir = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix955-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

/** name -> contents ("" for a folder) of a tar file. */
function tarEntries(buf) {
  const out = new Map();
  for (let at = 0; buf[at]; ) {
    const text = (from, length) => buf.toString("utf8", at + from, at + from + length).replace(/\0.*$/s, "");
    const size = parseInt(text(124, 12), 8), kind = text(156, 1);
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 32 : buf[at + i];
    assert.equal(parseInt(text(148, 8), 8), sum, "the check figure of the entry");
    out.set(text(0, 100), kind === "5" ? "folder" : buf.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

test("the plain copy holds every folder and file, also empty and large ones, and leaves nothing behind when it fails", async (t) => {
  const dir = path.join(tempDir(t), "books"), out = snapshotFile(dir);
  fs.mkdirSync(path.join(dir, "base", "1"), { recursive: true });
  fs.mkdirSync(path.join(dir, "pg_notify"));
  const large = Buffer.alloc(9 * 1024 * 1024 + 77, "sjmr");
  fs.writeFileSync(path.join(dir, "base", "1", "large"), large);
  fs.writeFileSync(path.join(dir, "base", "empty"), "");
  fs.writeFileSync(path.join(dir, "PG_VERSION"), "18\n");
  fs.writeFileSync(path.join(dir, "postmaster.pid"), "1");
  assert.deepEqual(writeFolderTar(dir, out), { files: 3, bytes: large.length + 3 });
  const raw = fs.readFileSync(out), got = tarEntries(raw);
  assert.deepEqual([...got.keys()].sort(), ["/PG_VERSION", "/base", "/base/1", "/base/1/large", "/base/empty", "/pg_notify"]);
  assert.ok(large.equals(got.get("/base/1/large")));
  assert.equal(got.get("/pg_notify"), "folder");
  assert.equal(raw.length % 512, 0);
  assert.ok(raw.equals(zlib.gunzipSync(await gzipFile(out))));
  clearSnapshot(dir);
  assert.equal(fs.existsSync(out), false);
  fs.writeFileSync(path.join(dir, "n".repeat(120)), "x");
  assert.throws(() => writeFolderTar(dir, out), /too long/);
  assert.equal(fs.existsSync(out), false);
});

test("the books engine writes the copy between two questions; it opens with the same rows and the books go on", { timeout: 120_000 }, async (t) => {
  const dir = path.join(tempDir(t), "pgdata"), paths = enginePaths(path.resolve(import.meta.dirname, ".."));
  const live = createEngine({ ...paths, dir, flushOff: true });
  t.after(() => live.close());
  await live.waitReady;
  await live.exec("create table a (x int primary key, note text); insert into a select g, repeat('n', 50) from generate_series(1, 5000) g");
  const asked = [live.snapshotTar(snapshotFile(dir)), live.exec("insert into a values (5001, 'after')")];
  assert.ok((await asked[0]).files > 500);
  await asked[1];
  const bytes = await gzipFile(snapshotFile(dir));
  const copy = createEngine({ ...paths, memory: true, loadDataDir: new File([bytes], "pgdata.tar.gz", { type: "application/x-gzip" }) });
  t.after(() => copy.close());
  await copy.waitReady;
  assert.equal((await copy.query("select count(*)::int as n from a")).rows[0].n, 5000);
  assert.equal((await live.query("select count(*)::int as n from a")).rows[0].n, 5001);
  await assert.rejects(copy.snapshotTar(snapshotFile(dir)), /not in a folder/);
});

test("the real books answer while a safety copy is made, the copy can be restored, and the slower way still works", { timeout: 300_000 }, async (t) => {
  const root = tempDir(t), folder = path.join(root, "copies");
  await initBooks(root);
  t.after(() => closeBooks().catch(() => {}));
  await booksQuery("insert into customers (id, customer_code, name) select 'c' || g, 'C' || g, 'Customer ' || g from generate_series(1, 3000) g", []);
  const waits = [];
  let made = null;
  const from = performance.now();
  const copying = makeSafetyCopy(folder, "main", 3).then((r) => { made = r; });
  while (!made) {
    const asked = performance.now();
    await booksQuery("select count(*)::int as n from customers", []);
    waits.push(performance.now() - asked);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await copying;
  const all = performance.now() - from;
  assert.equal(made.ok, true, made.error);
  assert.ok(waits.length > 5, `questions answered meanwhile: ${waits.length}`);
  assert.ok(Math.max(...waits) < all / 2, `longest wait ${Math.round(Math.max(...waits))} of ${Math.round(all)} ms`);
  const left = (dir) => fs.readdirSync(dir, { recursive: true }).filter((name) => /\.(tar|part)$/.test(name));
  assert.deepEqual(left(root), []);
  const target = path.join(root, "restored", "pgdata");
  await restoreSafetyCopyFile(root, made.file, target);
  assert.ok(fs.existsSync(path.join(target, "PG_VERSION")));
  // the plain file cannot be written (here: a folder has its name): the copy is made as before
  const books = fs.readdirSync(path.join(root, "books"), { recursive: true }).find((name) => name.endsWith("pgdata")) || "pgdata";
  fs.mkdirSync(snapshotFile(path.join(root, "books", books)));
  const said = [], log = console.log;
  console.log = (...parts) => said.push(parts.join(" "));
  const slower = await makeSafetyCopy(folder, "main", 3).finally(() => { console.log = log; });
  assert.equal(slower.ok, true, slower.error);
  assert.ok(said.some((line) => /quick safety copy not possible/.test(line)));
});

test("quiet = nobody works: what an open window asks by itself does not count, a click or a save does", async (t) => {
  const token = process.env.SJMR_HOST_OPEN_TOKEN;
  process.env.SJMR_HOST_OPEN_TOKEN = "fix955";
  const root = tempDir(t);
  await initBooks(root);
  t.after(async () => { await closeBooks().catch(() => {}); if (token === undefined) delete process.env.SJMR_HOST_OPEN_TOKEN; else process.env.SJMR_HOST_OPEN_TOKEN = token; });
  await booksQuery("insert into staff_users (id, user_id, username, name, role, permissions, is_active, password_hash) values ('s1', 'user-admin', 'admin', 'Admin', 'ADMIN', '{}', true, 'x')", []);
  const ask = async (name) => {
    const headers = { "x-sjmr-host-token": "fix955", ...(await windowSessionHeaders("user-admin", root)) };
    const body = JSON.stringify({ name, method: "GET", data: null, userId: "user-admin" });
    const req = { method: "POST", headers, socket: { remoteAddress: "127.0.0.1" }, on(e, fn) { if (e === "data") fn(Buffer.from(body)); if (e === "end") fn(); } };
    const res = { statusCode: 0, body: "", setHeader() {}, end(x) { this.body = String(x || ""); } };
    await handleBooksRequest(req, res, new URL("http://127.0.0.1/__desktop/fn"), 18765);
    assert.ok(![401, 403, 409].includes(res.statusCode), `${name}: ${res.statusCode} ${res.body}`);
  };
  await ask("masters.getMe");
  await ask("dashboard-tasks.pollDashboardAlerts");
  assert.ok(userQuietMs() > USER_QUIET_MS);
  await ask("sales.listInvoices");
  assert.ok(userQuietMs() < 5000);
  assert.ok(USER_QUIET_MS > 30_000, "a window reports typing at most every 30 seconds");
  const src = read("desktop/books-server.mjs");
  const names = [...src.slice(src.indexOf("const TIMER_ACTIONS"), src.indexOf("function noteUserAction")).matchAll(/"([a-z-]+\.\w+)"/g)].map((m) => m[1]);
  assert.ok(names.length >= 5);
  for (const name of names) assert.ok(READ_NAMES.includes(name) || WRITE_NAMES.includes(name) || name === "books-sync.syncPending", name);
  assert.match(src.slice(src.indexOf('url.pathname === "/__desktop/activity"')), /noteUserAction\(\);\s*const result = touchActivity\(/);
});

test("opening a form starts the PDF browser only after a quiet moment, and never by force", { timeout: 60_000 }, async (t) => {
  t.after(() => closePdfBrowser());
  await closePdfBrowser();
  let last = 0, done = false; // quiet for long before the form was opened: the form itself still gets its time
  const quietMs = () => Date.now() - last;
  const warmed = warmPdfBrowser({ soon: true, freeBytes: 4e9, quietMs }).then((ok) => { done = true; return ok; });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  last = Date.now(); // another click
  await new Promise((resolve) => setTimeout(resolve, 2500));
  assert.equal(done, false);
  await warmed;
  assert.ok(quietMs() >= 2_900);
  assert.match(read("desktop/run.mjs"), /setTimeout\(\(\) => void preparePdfLibrary\(userQuietMs\), 60_000\)\.unref\(\)/);
  assert.equal((read("scripts/pack-windows.mjs").match(/"books-snapshot\.mjs",/g) || []).length, 2);
});
