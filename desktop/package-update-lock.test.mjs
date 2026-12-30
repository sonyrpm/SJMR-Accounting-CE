// Pre-merge review finding 3 (2026-11-04): the PostgreSQL package update must hold the books (no new save, no company change) from before the
// safety copy until the update or its rollback has finished, and release them in a finally.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { abortCompany, beforePgUpdate, booksRequestGate, closeBooks, confirmCompany, createCompany, deleteCompany, handleBooksRequest, initBooks, openCompany, readCompanyRegistry, recordLogin, rememberLicense, trackNativeOp } from "./books-server.mjs";
import { pgPackageRequest } from "./pg-package.mjs";

const ADMIN = { action: "update", role: "ADMIN", hostTrusted: true, licenceState: { state: "active", canPost: true, modules: ["postgresEngine"] } };
const fakePg = (log, { fail = false } = {}) => ({ update: async () => { log.push("update"); if (fail) throw new Error("update blew up"); return { ok: true, version: "18.7-1" }; }, status: () => ({}) });

test("the hold is released after the update, after a failed update, and never taken when the hook refuses", async () => {
  const log = [];
  const hook = { beforeUpdate: async () => { log.push("hold"); return { ok: true, release: async () => { log.push("release"); } }; } };
  const ok = await pgPackageRequest(fakePg(log), { ...ADMIN, ...hook });
  assert.equal(ok.body.ok, true);
  assert.deepEqual(log, ["hold", "update", "release"], "released AFTER the update, once");
  log.length = 0;
  await assert.rejects(pgPackageRequest(fakePg(log, { fail: true }), { ...ADMIN, ...hook }), /update blew up/);
  assert.deepEqual(log, ["hold", "update", "release"], "released even when the update throws");
  log.length = 0;
  const refused = await pgPackageRequest(fakePg(log), { ...ADMIN, beforeUpdate: async () => ({ ok: false, error: "busy" }) });
  assert.equal(refused.body.ok, false); assert.deepEqual(log, [], "no update, nothing to release");
  // a hook without release (the older shape) still works
  const old = await pgPackageRequest(fakePg(log), { ...ADMIN, beforeUpdate: async () => ({ ok: true }) });
  assert.equal(old.body.ok, true);
});

const GATE = { headers: {} };

test("real books: while the update holds them every write is refused with 423 (the gate every HTTP save passes), a second hold is refused, and the release opens them again", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-pkglock-"));
  try {
    await initBooks(root);
    assert.equal(booksRequestGate(GATE, { write: true }), null, "writes pass before the update");
    const held = await beforePgUpdate();
    assert.equal(held.ok, true); assert.equal(typeof held.release, "function");
    const during = booksRequestGate(GATE, { write: true });
    assert.equal(during.status, 423); assert.equal(during.code, "BOOKS_MOVING", "a save that starts during the update is refused, not lost");
    assert.equal(booksRequestGate(GATE, { write: false }), null, "reads stay open");
    assert.equal(booksRequestGate(GATE, { write: false, ddl: true }).status, 423, "schema changes are paused too");
    const second = await beforePgUpdate();
    assert.equal(second.ok, false); assert.match(second.error, /Another books operation/);
    await held.release();
    assert.equal(booksRequestGate(GATE, { write: true }), null, "saving works again after the release");
    await held.release(); // a second release is harmless
    assert.equal(booksRequestGate(GATE, { write: true }), null);
  } finally {
    await closeBooks().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// The update freeze must not be clearable by an ordinary company switch, and the lifecycle of a company must not
// run beside an install or update. Reproduced on two real PGlite companies: the old code let openCompany change the active company and reset the freeze.
async function twoCompanies(root) {
  if (!readCompanyRegistry(root)) await openCompany("main"); // registers the existing books as company main
  const reg = readCompanyRegistry(root);
  reg.companies.push({ id: "shop", name: "Shop", path: "books/companies/shop/pgdata", country: "AE", createdAt: "2026-10-05T00:00:00.000Z" });
  fs.mkdirSync(path.join(root, "books", "companies", "shop", "pgdata"), { recursive: true });
  fs.writeFileSync(path.join(root, "books", "companies.json"), JSON.stringify(reg, null, 2));
}

test("finding A: during an install or update every company change is refused, nothing changes, the freeze stays; afterwards the same change works", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-maint-"));
  try {
    await initBooks(root);
    await twoCompanies(root);
    let held = null;
    await trackNativeOp("update-package", "Updating PostgreSQL", async () => {
      held = await beforePgUpdate();
      assert.equal(held.ok, true);
      assert.equal(booksRequestGate(GATE, { write: true }).status, 423, "writes paused");
      await assert.rejects(openCompany("shop"), /being set up or updated/);
      await assert.rejects(createCompany({ name: "Other", country: "AE" }, { username: "admin", password: "admin" }), /being set up or updated/);
      await assert.rejects(confirmCompany({}), /being set up or updated/);
      await assert.rejects(abortCompany(), /being set up or updated/);
      await assert.rejects(deleteCompany("shop"), /being set up or updated/);
      assert.equal(readCompanyRegistry(root).active, "main", "the active company did not change");
      assert.equal(booksRequestGate(GATE, { write: true }).status, 423, "the freeze was NOT cleared by the refused company changes");
      await closeBooks();
      await initBooks(root);
    });
    // a second operation of the same kind is refused while one holds the installation
    await assert.rejects(trackNativeOp("update-package", "A", async () => { await trackNativeOp("install-package", "B", async () => 1); }), /Another database operation is running/);
    if (held) await held.release();
    await openCompany("shop");
    assert.equal(readCompanyRegistry(root).active, "shop", "after the operation the company change works");
  } finally {
    await closeBooks().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("finding A: an install or update cannot start while a company operation is running", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-maint2-"));
  try {
    await initBooks(root);
    await twoCompanies(root);
    const opening = openCompany("shop");
    await new Promise((r) => setImmediate(r));
    await assert.rejects(trackNativeOp("update-package", "Updating PostgreSQL", async () => 1), /company is being opened, created, moved or deleted/);
    await opening;
    assert.equal(await trackNativeOp("update-package", "Updating PostgreSQL", async () => 7), 7, "free again once the company operation ended");
    // a move or a go back is itself a company operation and is not refused by this rule
    await trackNativeOp("convert", "Moving X", async () => 1);
  } finally {
    await closeBooks().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
});
