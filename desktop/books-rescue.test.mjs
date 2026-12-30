// Fix 218: books damaged by a crash. The start-up says so (instead of crashing), the repair puts the newest good safety copy back,
// the health check tests every company on a copy, and nothing is ever deleted.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { applyGuardAction, booksHealth, booksQuery, closeBooks, handleBooksRequest, initBooks, makeSafetyCopy, readCompanyRegistry, recordLogin, repairCompanyBooks, writeCompanyRegistry } from "./books-server.mjs";
import { listSafetyCopies, safetyFolder, readProtection, writeGuardAction, writeMissingNotice, readMissingNotice } from "./books-protection.mjs";
import { copyTime, looksTransient } from "./books-rescue.mjs";

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(REPO, file), "utf8");

function tmpRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-rescue-"));
}
async function rmRoot(root) {
  await closeBooks();
  fs.rmSync(root, { recursive: true, force: true });
}

test("a damaged books folder is reported as BOOKS_DAMAGED with the newest safety copy; nothing is created or deleted", { timeout: 240000 }, async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C-1', 'First')");
    const folder = safetyFolder(root, readProtection(root).config);
    const made = await makeSafetyCopy(folder, "main", 5);
    assert.equal(made.ok, true, made.error);
    await booksQuery("insert into customers (id, customer_code, name) values ('c2', 'C-2', 'Second, after the copy')");
    await closeBooks();

    // healthy: the check finds it fine
    const healthy = await booksHealth(root);
    assert.equal(healthy.length, 1);
    assert.equal(healthy[0].state, "ok");

    // the crash: the control file of the database is gone
    const pgdata = path.join(root, "books", "pgdata");
    fs.rmSync(path.join(pgdata, "global", "pg_control"), { force: true });
    const damaged = await booksHealth(root);
    assert.equal(damaged[0].state, "damaged", "the check sees it (on a copy, the original is not touched)");
    assert.ok(fs.existsSync(path.join(pgdata, "PG_VERSION")), "the check left the folder alone");

    await assert.rejects(
      () => initBooks(root),
      (err) => err.code === "BOOKS_DAMAGED" && err.problem.kind === "damaged" && err.problem.copyName === made.name && /could not be opened/.test(err.message),
    );
  } finally {
    await rmRoot(root);
  }
});

test("repair: the newest good safety copy comes back, the damaged files are kept, and the next start opens", { timeout: 240000 }, async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    await booksQuery("insert into customers (id, customer_code, name) values ('c1', 'C-1', 'First')");
    const folder = safetyFolder(root, readProtection(root).config);
    assert.equal((await makeSafetyCopy(folder, "main", 5)).ok, true);
    await closeBooks();
    const pgdata = path.join(root, "books", "pgdata");
    fs.rmSync(path.join(pgdata, "global", "pg_control"), { force: true });

    // what the start-up does: notice -> person presses Repair -> the next start repairs before opening
    let problem;
    try {
      await initBooks(root);
    } catch (err) {
      problem = err.problem;
    }
    assert.ok(problem, "start-up stopped with a notice");
    writeMissingNotice(root, problem);
    assert.equal(readMissingNotice(root).kind, "damaged");
    assert.equal(writeGuardAction(root, "repair", problem.copyFile), true);
    const done = await applyGuardAction(root);
    assert.equal(done.action, "repair");
    const kept = fs.readdirSync(path.join(root, "books")).filter((n) => n.startsWith("pgdata-damaged-"));
    assert.equal(kept.length, 1, "the damaged folder was renamed, not deleted");
    assert.equal(readMissingNotice(root), null, "the notice is cleared");

    await initBooks(root);
    const rows = await booksQuery("select name from customers order by id");
    assert.deepEqual(rows.rows ? rows.rows.map((r) => r.name) : rows.map((r) => r.name), ["First"], "the copy's data is there; work after the copy is not");
    assert.ok(fs.readFileSync(path.join(root, "books", "books-repair.log"), "utf8").includes("restored from"));
  } finally {
    await rmRoot(root);
  }
});

test("repair without a safety copy changes nothing and says so; a copy that does not open is skipped", { timeout: 240000 }, async () => {
  const root = tmpRoot();
  try {
    await initBooks(root);
    await booksQuery("insert into settings (id, company_name) values ('company', 'Acme')");
    const folder = safetyFolder(root, readProtection(root).config);
    assert.equal((await makeSafetyCopy(folder, "main", 5)).ok, true);
    await closeBooks();
    const pgdata = path.join(root, "books", "pgdata");
    // a newer but broken copy: the older good one is used
    const [good] = listSafetyCopies(folder, "main");
    fs.writeFileSync(path.join(folder, "books-main-2999-01-01T00-00-00Z.sjmr.safe"), Buffer.from("not a safety copy"));
    fs.rmSync(path.join(pgdata, "global", "pg_control"), { force: true });
    const done = await repairCompanyBooks(root, pgdata);
    assert.equal(done.ok, true);
    assert.equal(done.copy.name, good.name, "the broken newer copy was skipped");
    assert.equal(done.tried.length, 1);
    // nothing to restore from
    fs.rmSync(path.join(pgdata, "global", "pg_control"), { force: true });
    for (const c of listSafetyCopies(folder, "main")) fs.rmSync(c.file, { force: true });
    const none = await repairCompanyBooks(root, pgdata);
    assert.equal(none.ok, false);
    assert.match(none.error, /No safety copy/);
    assert.ok(fs.existsSync(pgdata), "nothing was moved");
  } finally {
    await rmRoot(root);
  }
});

test("a busy file or no disk space is not mistaken for damaged books; the copy time is read from the file name", () => {
  assert.equal(looksTransient(new Error("EBUSY: resource busy or locked")), true);
  assert.equal(looksTransient(new Error("ENOSPC: no space left on device")), true);
  assert.equal(looksTransient(new Error("Aborted(). Build with -sASSERTIONS for more info.")), false);
  assert.equal(copyTime({ name: "books-main-2026-10-27T14-00-00Z.sjmr.safe", at: "x" }), "2026-10-27 14:00 UTC");
});

test("startup recovers a restore interrupted after retiring the original PGlite folder", {timeout:120000}, async()=>{
 const root=tmpRoot();
 try {
  await initBooks(root);await booksQuery("insert into settings(id,company_name) values('company','Recovery fixture')");
  await booksQuery("insert into customers(id,customer_code,name) values('durable-customer','RC-1','Retained')");await closeBooks();
  const live=path.join(root,'books','pgdata'),aside=live+'-before-restore-interrupted';
  fs.renameSync(live,aside);fs.mkdirSync(live+'.before-restore-new');
  fs.writeFileSync(live+'.restore-journal.json',JSON.stringify({version:1,hadLive:true,tmp:'pgdata.before-restore-new',aside:path.basename(aside)}));
  await initBooks(root);
  assert.equal((await booksQuery("select name from customers where id='durable-customer'"))[0].name,'Retained');
  assert.equal(fs.existsSync(live+'.restore-journal.json'),false);
 }finally{await rmRoot(root);}
});
