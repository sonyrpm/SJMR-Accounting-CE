import { backupIsEncrypted, decodeSafetyBackup } from "./backup-codec.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  applyGuardAction,
  assertBooksPresent,
  booksQuery,
  closeBooks,
  initBooks,
  makeSafetyCopy,
  protectionApi,
  restoreSafetyCopyFile,
} from "./books-server.mjs";
import {
  PROTECTION_DEFAULTS,
  booksMissingProblem,
  copyDue,
  listSafetyCopies,
  markerFile,
  protectionFile,
  pruneSafetyCopies,
  readMissingNotice,
  readProtection,
  safetyCopyName,
  safetyFolder,
  writeGuardAction,
  writeMissingNotice,
  writeProtection,
} from "./books-protection.mjs";
import { applyLock, lockArgs, removeLock, unlockArgs } from "./books-lock.mjs";
import { actionPermitted, handleProtectionRoute } from "./server-gate.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const read = (rel) => fs.readFileSync(path.join(here, rel), "utf8");

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-protect-"));
}

async function rmRoot(root) {
  await closeBooks();
  fs.rmSync(root, { recursive: true, force: true });
}

const used = (dir) => fs.existsSync(path.join(dir, "PG_VERSION"));

test("the three switches are ON by default and bad values are cleaned", () => {
  const root = tmpRoot();
  try {
    const now = readProtection(root);
    assert.deepEqual(now.config, { ...PROTECTION_DEFAULTS });
    assert.equal(now.config.lock && now.config.copies && now.config.guard, true);
    fs.mkdirSync(path.join(root, "books"), { recursive: true });
    writeProtection(root, { config: { guard: false, copyEveryHours: 9999, copyKeep: 0, copyFolder: "relative/path", lock: "no" } });
    const next = readProtection(root).config;
    assert.equal(next.guard, false);
    assert.equal(next.lock, true);
    assert.equal(next.copyEveryHours, 168);
    assert.equal(next.copyKeep, 1);
    assert.equal(next.copyFolder, "");
    fs.writeFileSync(protectionFile(root), "{ not json");
    assert.equal(readProtection(root).config.guard, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("writing a switch never creates the books folder", () => {
  const root = tmpRoot();
  try {
    assert.equal(writeProtection(root, { config: { guard: false } }), false);
    assert.equal(fs.existsSync(path.join(root, "books")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("guard: books that existed and are gone stop the start; no new empty books are created", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    assert.ok(fs.existsSync(markerFile(root)));
    await closeBooks();
    fs.rmSync(path.join(root, "books"), { recursive: true, force: true });
    await assert.rejects(() => initBooks(root), (err) => err.code === "BOOKS_MISSING" && /Your books are missing/.test(err.message));
    assert.equal(fs.existsSync(path.join(root, "books", "pgdata")), false, "nothing was created");
    assert.throws(() => assertBooksPresent(root, path.join(root, "books", "pgdata")), (err) => err.code === "BOOKS_MISSING");
  } finally {
    await rmRoot(root);
  }
});

test("guard: a first start, a switched-off guard and a moved data folder open normally", async () => {
  const fresh = tmpRoot();
  const off = tmpRoot();
  try {
    await initBooks(fresh);
    assert.ok(fs.existsSync(path.join(fresh, "books", "pgdata", "PG_VERSION")), "first start creates books");
    await closeBooks();
    await initBooks(off);
    writeProtection(off, { config: { guard: false } });
    await closeBooks();
    fs.rmSync(path.join(off, "books", "pgdata"), { recursive: true, force: true });
    await initBooks(off);
    assert.ok(fs.existsSync(path.join(off, "books", "pgdata", "PG_VERSION")), "guard off = old behaviour");
  } finally {
    await rmRoot(fresh);
    await rmRoot(off);
  }
});

test("guard: Start new empty books on purpose drops the marker and opens empty books", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await closeBooks();
    fs.rmSync(path.join(root, "books", "pgdata"), { recursive: true, force: true });
    let problem = null;
    try {
      await initBooks(root);
    } catch (err) {
      problem = err.problem;
    }
    assert.ok(problem);
    writeMissingNotice(root, problem);
    assert.ok(readMissingNotice(root));
    writeGuardAction(root, "empty");
    assert.deepEqual(await applyGuardAction(root), { action: "empty" });
    assert.equal(readMissingNotice(root), null);
    await initBooks(root);
    assert.ok(fs.existsSync(path.join(root, "books", "pgdata", "PG_VERSION")));
    assert.equal(await applyGuardAction(root), null, "the choice is used once");
  } finally {
    await rmRoot(root);
  }
});

test("safety copy: verified, named by company, newest N kept, restore brings the books back", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C1', 'Kept')");
    const folder = safetyFolder(root, readProtection(root).config);
    assert.equal(folder, path.join(root, "safety-copies"));
    const firstCopy = makeSafetyCopy(folder, "main", 2);
    const overlapping = await makeSafetyCopy(folder, "main", 2);
    const first = await firstCopy;
    assert.equal(overlapping.busy, true);
    assert.equal(first.ok, true, first.error);
    assert.match(first.name, /^books-main-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.sjmr\.safe$/);
    assert.ok(first.size > 1000);
    const encrypted = fs.readFileSync(first.file);
    assert.equal(backupIsEncrypted(encrypted.toString()), true);
    const archive = await decodeSafetyBackup(encrypted);
    const legacy = path.join(folder, "books-legacy-2026-01-01T00-00-00Z.tar.gz");
    fs.writeFileSync(legacy, archive);
    assert.equal(listSafetyCopies(folder, "legacy").length, 1);
    const legacyTarget = path.join(root, "legacy-restored");
    await restoreSafetyCopyFile(root, legacy, legacyTarget);
    assert.ok(fs.existsSync(path.join(legacyTarget, "PG_VERSION")));
    await booksQuery("update settings set backup_encryption_enabled=false where id='company'");
    const plainCopy = await makeSafetyCopy(folder, "off-company", 2);
    assert.equal(plainCopy.ok, true, plainCopy.error);
    assert.equal(fs.readFileSync(plainCopy.file)[0], 0x1f);
    await booksQuery("update settings set backup_encryption_enabled=true where id='company'");
    assert.equal(fs.readdirSync(folder).some((n) => n.endsWith(".part")), false);

    // two more copies with older names: only the newest 2 stay
    fs.copyFileSync(first.file, path.join(folder, safetyCopyName("main", new Date("2026-01-01T00:00:00Z"))));
    fs.copyFileSync(first.file, path.join(folder, safetyCopyName("main", new Date("2026-02-01T00:00:00Z"))));
    fs.copyFileSync(first.file, path.join(folder, safetyCopyName("shop", new Date("2026-01-01T00:00:00Z"))));
    const removed = pruneSafetyCopies(folder, "main", 2);
    assert.equal(removed.length, 1);
    assert.equal(listSafetyCopies(folder, "main").length, 2);
    assert.equal(listSafetyCopies(folder, "shop").length, 1, "another company's copy is not pruned");

    // books lost, guard stops the start, restore the latest copy
    await closeBooks();
    fs.rmSync(path.join(root, "books", "pgdata"), { recursive: true, force: true });
    let problem = null;
    try {
      await initBooks(root);
    } catch (err) {
      problem = err.problem;
    }
    assert.ok(problem);
    assert.equal(problem.copyName, listSafetyCopies(folder, "main")[0].name);
    writeMissingNotice(root, problem);
    writeGuardAction(root, "restore", problem.copyFile);
    const done = await applyGuardAction(root);
    assert.equal(done.action, "restore");
    await initBooks(root);
    const rows = await booksQuery("select name from customers where id = 'c1'");
    assert.equal(rows[0].name, "Kept");
  } finally {
    await rmRoot(root);
  }
});

test("safety copy: refused while a save is open; a restore only takes files from the safety folder", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    const folder = safetyFolder(root, readProtection(root).config);
    const busy = await Promise.race([
      (async () => {
        await booksQuery("begin");
        try {
          return await makeSafetyCopy(folder, "main", 3);
        } finally {
          await booksQuery("rollback");
        }
      })(),
    ]);
    assert.equal(busy.ok, false);
    assert.equal(busy.busy, true);
    await closeBooks();
    fs.rmSync(path.join(root, "books", "pgdata"), { recursive: true, force: true });
    const outside = path.join(root, "books-main-2026-01-01T00-00-00Z.tar.gz");
    fs.writeFileSync(outside, "not a copy");
    writeMissingNotice(root, { message: "x", pgdata: path.join(root, "books", "pgdata") });
    writeGuardAction(root, "restore", outside);
    assert.equal(await applyGuardAction(root), null);
  } finally {
    await rmRoot(root);
  }
});

test("copyDue follows the hours and the switch", () => {
  const cfg = { ...PROTECTION_DEFAULTS, copyEveryHours: 6 };
  const now = Date.parse("2026-10-13T12:00:00Z");
  assert.equal(copyDue(cfg, { copyLast: {} }, "main", now), true);
  assert.equal(copyDue(cfg, { copyLast: { main: "2026-10-13T08:00:00Z" } }, "main", now), false);
  assert.equal(copyDue(cfg, { copyLast: { main: "2026-10-13T05:00:00Z" } }, "main", now), true);
  assert.equal(copyDue({ ...cfg, copies: false }, { copyLast: {} }, "main", now), false);
});

test("booksMissingProblem says nothing without a marker or when the folder is used", () => {
  const root = tmpRoot();
  try {
    const pg = path.join(root, "books", "pgdata");
    assert.equal(booksMissingProblem(root, pg, used, "main"), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Windows lock: only owner, Administrators and SYSTEM; undone at once if the owner would be shut out", async () => {
  const root = tmpRoot();
  try {
    fs.mkdirSync(path.join(root, "books"), { recursive: true });
    const args = lockArgs("C:\\x\\books", "PC\\user");
    assert.ok(args.includes("/inheritance:r"));
    assert.ok(args.includes("PC\\user:(OI)(CI)F"));
    assert.ok(args.includes("*S-1-5-32-544:(OI)(CI)F"));
    assert.ok(args.includes("*S-1-5-18:(OI)(CI)F"));
    assert.equal(args.some((a) => /Users|Everyone/i.test(a)), false);
    assert.deepEqual(unlockArgs("D"), ["D", "/reset", "/T", "/C", "/Q"]);

    const calls = [];
    const ok = await applyLock(root, { platform: "win32", user: "PC\\user", run: async (a) => (calls.push(a), { ok: true }), check: () => true });
    assert.equal(ok.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], path.join(root, "books"));

    const calls2 = [];
    const bad = await applyLock(root, { platform: "win32", user: "PC\\user", run: async (a) => (calls2.push(a), { ok: true }), check: () => false });
    assert.equal(bad.ok, false);
    assert.equal(calls2.length, 2, "lock then unlock");
    assert.equal(calls2[1][1], "/reset");

    const other = await applyLock(root, { platform: "linux" });
    assert.equal(other.ok, false);
    assert.equal(other.skipped, true);

    const calls3 = [];
    const gone = await removeLock(root, { platform: "win32", run: async (a) => (calls3.push(a), { ok: true }) });
    assert.equal(gone.ok, true);
    assert.equal(calls3[0][1], "/reset");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the protection route: view for backup viewers, changes for administrators only", async () => {
  assert.equal(actionPermitted("{}", "ADMIN", "protect.settings"), true);
  assert.equal(actionPermitted("{}", "ACCOUNTANT", "protect.settings"), false);
  assert.equal(actionPermitted("{}", "ACCOUNTANT", "protect.copy"), false);
  assert.equal(actionPermitted(JSON.stringify({ backup: { view: true } }), "VIEWER", "protect.status"), true);
  assert.equal(actionPermitted("{}", "VIEWER", "protect.status"), false);

  const seen = [];
  const protection = {
    status: () => ({ ok: true, config: { guard: true } }),
    save: async (body) => (seen.push(["save", body.guard]), { ok: true, config: { guard: body.guard } }),
    copyNow: async () => (seen.push(["copy"]), { ok: true }),
  };
  let allow = true;
  const server = http.createServer(async (req, res) => {
    const handled = await handleProtectionRoute(req, res, {
      method: req.method,
      pathname: new URL(req.url, "http://x").pathname,
      protection,
      authorize: async (_req, action) => (allow || action === "protect.status" ? { ok: true } : { ok: false, status: 403, error: "Not allowed" }),
    });
    if (handled === false) {
      res.statusCode = 405;
      res.end("{}");
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  const post = (body, p = "/__desktop/protection") =>
    new Promise((resolve) => {
      const req = http.request({ host: "127.0.0.1", port, method: "POST", path: p }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") }));
      });
      req.end(JSON.stringify(body));
    });
  try {
    assert.equal((await post({ action: "status" })).json.ok, true);
    assert.equal((await post({ action: "settings", guard: false })).json.config.guard, false);
    assert.equal((await post({ action: "copy-now" })).json.ok, true);
    assert.equal((await post({ action: "rm -rf" })).status, 400);
    allow = false;
    assert.equal((await post({ action: "settings", guard: false })).status, 403);
    assert.deepEqual(seen, [["save", false], ["copy"]]);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("protectionApi saves a folder only when it can be written, and reads the status", async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    const api = protectionApi(root);
    const status = api.status();
    assert.equal(status.config.lock, true);
    assert.equal(status.folder, path.join(root, "safety-copies"));
    assert.equal((await api.save({ copyFolder: "relative" })).ok, false);
    const other = path.join(root, "second-drive");
    const saved = await api.save({ copyFolder: other, copyKeep: 3, guard: false });
    assert.equal(saved.config.copyFolder, other);
    assert.equal(saved.config.copyKeep, 3);
    assert.equal(saved.config.guard, false);
    const made = await api.copyNow();
    assert.equal(made.copy.ok, true, made.copy.error);
    assert.equal(made.copies.length, 1);
    assert.equal(made.state.copyLastOk, true);
  } finally {
    await rmRoot(root);
  }
});

test("wiring: run.mjs stops on missing books, installer unlocks on uninstall, the Backup screen has the switches", () => {
  const run = read("run.mjs");
  assert.match(run, /applyGuardAction\(dataRoot\)/);
  assert.match(run, /err\.code === "BOOKS_MISSING"/);
  assert.match(run, /process\.exit\(4\)/);
  assert.match(run, /startProtectionLoops\(dataRoot\)/);
  assert.match(run, /handleProtectionRoute/);
  const nsi = read("installer/sjmr-installer.nsi");
  assert.match(nsi, /icacls\.exe" "\$0" \/reset \/T/);
  assert.match(nsi, /Push "\$INSTDIR\\books"\s+Call un\.UnlockDir/);
  assert.match(nsi, /could NOT be removed/);
  assert.match(nsi, /StrCmp \$1 "safety-copies" rdf_next/);
  assert.match(nsi, /StrCmp \$1 "books-marker\.json" rdf_next/);
  const electron = read("electron-main.cjs");
  assert.match(electron, /booksMissingChoice/);
  assert.match(electron, /Restore latest safety copy/);
  const card = fs.readFileSync(path.join(here, "..", "src", "components", "books-protection-card.tsx"), "utf8");
  for (const word of ["Windows lock on the books folder", "Automatic safety copies", "Missing-books guard"]) assert.ok(card.includes(word));
  const backup = fs.readFileSync(path.join(here, "..", "src", "routes", "_authed", "backup.tsx"), "utf8");
  assert.match(backup, /<BooksProtectionCard/);
  const server = read("books-server.mjs");
  assert.match(server, /assertBooksPresent\(rootDir, dataDir\)/);
  assert.match(server, /recordBooksMarker\(root, chosen\)/);
});

test("safety copies kept: default 4 (one day at 6 h); the old untouched default 14 becomes 4; a saved choice is kept", async () => {
  const P = await import("./books-protection.mjs");
  assert.equal(P.PROTECTION_DEFAULTS.copyKeep, 4);
  assert.equal(P.PROTECTION_DEFAULTS.copyEveryHours, 6);
  assert.equal(P.cleanConfig({}).copyKeep, 4);
  assert.equal(P.cleanConfig({ copyKeep: 14 }).copyKeep, 4, "old default nobody chose");
  assert.equal(P.cleanConfig({ copyKeep: 14, copyKeepByUser: true }).copyKeep, 14, "chosen by an Administrator");
  assert.equal(P.cleanConfig({ copyKeep: 9 }).copyKeep, 9, "any other saved value is kept");
  assert.equal(P.cleanConfig({ copyKeep: 0 }).copyKeep, 1);
  assert.equal(P.cleanConfig({ copyKeep: 500 }).copyKeep, 100);
  const nb = (await import("node:fs")).readFileSync(new URL("./native-backup.mjs", import.meta.url), "utf8");
  assert.match(nb, /keep = PROTECTION_DEFAULTS\.copyKeep/);
  const srv = (await import("node:fs")).readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  assert.match(srv, /patch\.copyKeepByUser = true/);
});
