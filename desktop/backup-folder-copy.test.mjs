// Fix 9: a backup that could not reach the backup folder is no longer silent: the main PC keeps how the last copy went, per company.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { backupCopyNotes, handleBackupRoute, makeFolder, writeBackupFile } from "./server-gate.mjs";

const BOOKS = JSON.stringify({ app: "sjmr-accounting", tables: { settings: [{ id: "company" }] } });

async function box(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-copy-"));
  fs.mkdirSync(path.join(root, "books"));
  fs.writeFileSync(path.join(root, "a-file"), "x"); // a folder below a file cannot exist: like a drive that is not there
  const at = { folder: path.join(root, "drive", "My Drive", "Backups"), company: "main", allow: true };
  const server = http.createServer((req, res) => void handleBackupRoute(req, res, {
    method: req.method, pathname: new URL(req.url, "http://x").pathname, dataRoot: root, savedFolder: async () => at.folder, companyId: () => at.company,
    authorize: async () => (at.allow ? { ok: true } : { ok: false, status: 403, error: "Not allowed" }),
  }).catch(() => { res.writeHead(500); res.end("crashed"); }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const call = async (name, body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/__desktop/${name}`, body ? { method: "POST", body: JSON.stringify(body) } : {});
    const text = await r.text();
    return { status: r.status, text, row: JSON.parse(text) };
  };
  return { root, at, call, save: (name = "A.sjmr.bak") => call("save-backup-file", { name, json: BOOKS }), copy: async () => (await call("backup-folder-copy")).row.copy };
}

test("a good copy, then a folder that is away, then good again", async (t) => {
  const b = await box(t);
  assert.equal(await b.copy(), null, "no copy yet");
  assert.equal((await b.save()).status, 200);
  assert.equal(fs.readFileSync(path.join(b.at.folder, "A.sjmr.bak"), "utf8"), BOOKS, "missing folders are made");
  const good = await b.copy();
  assert.deepEqual([good.ok, good.error, good.lastOkAt === good.at], [true, "", true]);

  // the cloud program is not running: the place of the folder is gone
  fs.renameSync(path.join(b.root, "drive"), path.join(b.root, "gone"));
  fs.writeFileSync(path.join(b.root, "drive"), "x");
  const bad = await b.save("B.sjmr.bak");
  assert.deepEqual([bad.status, bad.row.ok], [500, false]);
  assert.match(bad.row.error, /backup folder cannot be reached.*cloud program is running/);
  const failed = await b.copy();
  assert.deepEqual([failed.ok, failed.error, failed.lastOkAt], [false, `${bad.row.error} The backup is only in the backup list of the PC that made it.`, good.at], "the last good copy stays known");
  // what an automatic backup asks first: a plain reason, not a broken answer
  const place = await b.call("default-backup-folder");
  assert.deepEqual([place.status, place.row.error], [500, bad.row.error]);

  fs.unlinkSync(path.join(b.root, "drive"));
  fs.renameSync(path.join(b.root, "gone"), path.join(b.root, "drive"));
  assert.equal((await b.save("B.sjmr.bak")).status, 200);
  assert.equal((await b.copy()).ok, true);
});

test("per company, only for the folder in use, with the backup right, and without a path of the PC", async (t) => {
  const b = await box(t);
  await b.save();
  assert.doesNotMatch((await b.call("backup-folder-copy")).text, /My Drive|sjmr-copy-/);
  b.at.company = "second";
  assert.equal(await b.copy(), null);
  b.at.company = "main";
  b.at.folder = path.join(b.root, "other");
  assert.equal(await b.copy(), null, "a new folder has no copy yet");
  b.at.allow = false;
  assert.equal((await b.call("backup-folder-copy")).status, 403);
  assert.equal((await b.call("save-backup-file", { name: "A.sjmr.bak", json: "no backup" })).status, 403);
});

test("a wrong file is not a folder problem; a damaged note file is not an error", async (t) => {
  const b = await box(t);
  assert.equal((await b.call("save-backup-file", { name: "A.sjmr.bak", json: "{}" })).status, 400);
  assert.equal(await b.copy(), null);
  fs.writeFileSync(path.join(b.root, "books", "backup-folder-copies.json"), "{broken");
  assert.equal(await b.copy(), null);
  await b.save();
  assert.equal((await b.copy()).ok, true);
  const notes = backupCopyNotes(b.root);
  notes.write("", b.at.folder); notes.write("__proto__", b.at.folder);
  assert.equal(notes.read("toString", b.at.folder), null);
});

test("folders are made one by one; a place that cannot exist gives an error at once", async (t) => {
  const b = await box(t);
  makeFolder(path.join(b.root, "x", "y", "z"));
  assert.ok(fs.statSync(path.join(b.root, "x", "y", "z")).isDirectory());
  const away = path.join(b.root, "a-file", "Backups");
  assert.throws(() => makeFolder(away));
  assert.deepEqual([writeBackupFile(away, "A.sjmr.bak", BOOKS).ok, writeBackupFile(away, "A.sjmr.bak", BOOKS).status], [false, 500]);
});
