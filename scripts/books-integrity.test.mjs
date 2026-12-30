import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { acceptTimedOutSql, booksAreVirgin, classifySql, clearHisecLock, clearLoginLock, hisecLockMessage, loginLockMessage, loginMustChange, recordHisecFailure, recordLoginFailure, resetHisecLocks, resetLoginLocks, reviewBooksSql, reviewHisecAttempt, sqlRowsForCaller } from "../desktop/books-server.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

describe("booksAreVirgin", () => {
  it("treats missing status as not virgin so import never runs blind", () => {
    assert.equal(booksAreVirgin(null), false);
    assert.equal(booksAreVirgin(undefined), false);
  });

  it("is virgin only when there is no company and no invoices, customers, vouchers or purchases", () => {
    assert.equal(
      booksAreVirgin({ hasCompany: false, invoices: 0, customers: 0, vouchers: 0, purchases: 0 }),
      true,
    );
  });

  it("is not virgin when company exists even if invoices are 0 (masters-only after a crash)", () => {
    assert.equal(
      booksAreVirgin({ hasCompany: true, invoices: 0, customers: 3, vouchers: 0, purchases: 0 }),
      false,
    );
  });

  it("is not virgin when invoices or journals remain", () => {
    assert.equal(
      booksAreVirgin({ hasCompany: false, invoices: 1, customers: 0, vouchers: 0, purchases: 0 }),
      false,
    );
    assert.equal(
      booksAreVirgin({ hasCompany: false, invoices: 0, customers: 0, vouchers: 2, purchases: 0 }),
      false,
    );
    assert.equal(
      booksAreVirgin({ hasCompany: false, invoices: 0, customers: 0, vouchers: 0, purchases: 1 }),
      false,
    );
  });
});

describe("books transaction lock", () => {
  it("does not treat a savepoint rollback as the end of the transaction", () => {
    assert.equal(classifySql("begin"), "begin");
    assert.equal(classifySql("commit"), "end");
    assert.equal(classifySql("rollback"), "end");
    assert.equal(classifySql("rollback to savepoint sp_docno"), "savepoint-rollback");
    assert.equal(classifySql("release savepoint sp_voucher_no"), "savepoint-release");
    assert.equal(classifySql("select 1"), "query");
    assert.equal(classifySql("__CHECKPOINT__"), "checkpoint");
  });

  it("force-releases a stuck books lock after 30 seconds and skips checkpoint inside a transaction", () => {
    const books = readFileSync(join(ROOT, "desktop", "books-server.mjs"), "utf8");
    assert.match(books, /TX_LOCK_MS = 30_000/);
    assert.match(books, /force rollback/);
    assert.match(books, /if \(txSession \|\| pgInTx\) return \[\]/);
    assert.doesNotMatch(books, /txUntil = Date\.now\(\) \+ 120000/);
  });

  it("keeps price memory and outstanding-list lookups outside a transaction", () => {
    const price = readFileSync(join(ROOT, "src/lib/server/price-memory.ts"), "utf8");
    const sales = readFileSync(join(ROOT, "src/lib/server/sales.ts"), "utf8");
    assert.doesNotMatch(price, /query\(\s*["']begin/i);
    assert.doesNotMatch(price, /withTx\(/);
    assert.match(sales, /select id, invoice_no, invoice_date, total_amount, balance, status, subtotal, discount, vat_amount, to_jsonb\(i\)->>'due_date' as due_date from invoices i/);
  });
});

describe("desktop books must not be wiped on exit", () => {
  const books = readFileSync(join(ROOT, "desktop", "books-server.mjs"), "utf8");
  const run = readFileSync(join(ROOT, "desktop", "run.mjs"), "utf8");
  const electron = readFileSync(join(ROOT, "desktop", "electron-main.cjs"), "utf8");
  const start = readFileSync(join(ROOT, "desktop", "Start-SJMR.ps1"), "utf8");
  const shortcuts = readFileSync(join(ROOT, "desktop", "Install-Shortcuts.ps1"), "utf8");
  const localDb = readFileSync(join(ROOT, "src", "lib", "local-db.ts"), "utf8");
  const lanSql = readFileSync(join(ROOT, "src", "lib", "lan-sql.ts"), "utf8");
  const lock = readFileSync(join(ROOT, "desktop", "instance-lock.mjs"), "utf8");
  const pack = readFileSync(join(ROOT, "scripts", "pack-windows.mjs"), "utf8");

  it("saves then closes the books on shutdown", () => {
    assert.match(books, /export async function closeBooks/);
    assert.match(books, /await checkpointNow\(\)/);
    assert.match(books, /pg\.close/);
    assert.match(books, /setInterval\(\s*\(\)\s*=>\s*\{\s*void checkpoint\(\);\s*\},\s*CHECKPOINT_TIMING\.everyMs\)/);
    assert.match(books, /__CHECKPOINT__/);
    assert.match(run, /closeBooks/);
    assert.match(run, /\/__desktop\/shutdown/);
    assert.match(run, /gracefulExit/);
    assert.match(run, /isLoopback/);
    assert.match(run, /process\.on\("SIGTERM"/);
  });

  it("refuses to import over books that already have a company or journals", () => {
    assert.match(books, /if \(!booksAreVirgin\(status\)\)/);
    assert.match(books, /Will not replace books that already have company, invoices or journals/);
    assert.match(lanSql, /if \(!booksAreVirgin\(status\)\) return false/);
  });

  it("does not dump the browser copy into the desktop books on every open", () => {
    assert.doesNotMatch(localDb, /pushLocalBooksToServerIfEmpty/);
    assert.match(localDb, /const \{ readDesktopState, lanSql, booksBackendFor, rememberedServerMode, BOOKS_SERVICE_UNREACHABLE \}/);
  });

  it("closes the window by saving the books, not by leaving a hidden engine running", () => {
    assert.match(electron, /\/__desktop\/shutdown/);
    assert.match(electron, /quitAfterBooksSaved/);
    assert.match(electron, /stopBooksServer/);
    assert.match(electron, /e\.preventDefault\(\)/);
    assert.match(electron, /window-all-closed/);
  });

  it("ships an Office PC client window that does not start books", () => {
    assert.match(electron, /isClientLaunch/);
    assert.match(electron, /--client/);
    assert.match(electron, /office-client.json/);
    assert.match(electron, /client-setup.html/);
    assert.match(electron, /sjmr-office-save/);
    assert.match(pack, /preload\.cjs/);
    assert.match(pack, /copyNpmTree\("exceljs"\)/);
    assert.match(pack, /walkNestedPackageDeps/);
    assert.match(pack, /exceljs sidecar copy failed|exceljs was not copied/);
    assert.match(pack, /Excel helper did not load|failed to load from the packed app folder/);
  });

  it("lets the desktop window own the books so a second engine is not started beside it", () => {
    const electronIdx = start.indexOf("Test-Path $electron");
    const startNodeIdx = start.indexOf("Start-Process -FilePath $node");
    assert.ok(electronIdx >= 0, "Start-SJMR must look for the desktop window");
    assert.ok(startNodeIdx > electronIdx, "must start the window first; only start a hidden engine for the browser fallback");
    assert.match(start, /Closing the window saves invoices then stops the books/);
  });

  it("asks the books to save before force-stopping during update or uninstall", () => {
    assert.match(shortcuts, /\/__desktop\/shutdown/);
    // Fix 718: setup already has permission to close, so it asks the books to shut down itself (no CloseMainWindow, which would ask again)
    assert.match(shortcuts, /GracefulFirst -or \$Prompt/);
    assert.doesNotMatch(shortcuts, /CloseMainWindow/);
  });

  it("takes a machine-wide lock before opening the books so a second engine cannot start", () => {
    const lockIdx = run.indexOf("acquireInstanceLock");
    const initIdx = run.indexOf("await initBooks");
    assert.ok(lockIdx >= 0 && lockIdx < initIdx, "must lock before opening pgdata");
    assert.match(run, /findExistingBooksPort/);
    assert.match(run, /AlreadyRunningError/);
    assert.match(run, /already running on this PC/);
    assert.match(lock, /LOCK_NAME = "SJMR-Accounting-books"/);
    assert.match(lock, /win32/);
    assert.match(lock, /pipe/);
    assert.match(electron, /SJMR-Accounting-books/);
    assert.match(electron, /instanceLockHeld/);
    assert.match(electron, /if \(await instanceLockHeld\(\)\) return false/);
    assert.match(electron, /probeExistingPort/);
    assert.match(electron, /if \(spawned\) await stopBooksServer/);
    assert.match(pack, /instance-lock\.mjs/);
  });

  it("does not shut the books down when a second window is opened", () => {
    const idx = electron.indexOf("if (!gotLock)");
    const elseIdx = electron.indexOf("} else {", idx);
    const quitBooks = electron.indexOf("quitAfterBooksSaved", idx);
    assert.ok(idx >= 0 && elseIdx > idx);
    assert.ok(quitBooks > elseIdx, "second-instance quit must not stop the books");
  });

  it("applies 21 Sep pack columns on every books open", () => {
    const mig = readFileSync(join(ROOT, "migrations", "0017_pack_210926.sql"), "utf8");
    assert.match(mig, /sales_discount_enable/);
    assert.match(mig, /receipts add column if not exists description/);
    assert.match(mig, /vendor_payments add column if not exists description/);
    const seed = readFileSync(join(ROOT, "src/lib/ensure-seed.ts"), "utf8");
    const ready = seed.slice(seed.indexOf("async function runBooksReady"));
    const versionGate = ready.indexOf("if (ver >= BOOKS_READY_VERSION");
    const schema = ready.indexOf("await ensureLedgerSchema");
    assert.ok(schema >= 0 && schema < versionGate, "schema repair must run before the version skip");
  });
});

describe("login lock, SQL rights and a cancelled save", () => {
  it("uses the same wrong-password message and then pauses the username", () => {
    resetLoginLocks();
    const now = Date.UTC(2026, 9, 5);
    for (let i = 0; i < 4; i += 1) assert.equal(recordLoginFailure("Clerk", now), "Wrong username or password");
    assert.equal(loginLockMessage("clerk", now), "");
    assert.equal(recordLoginFailure("clerk", now), "Wrong username or password");
    assert.equal(loginLockMessage("clerk", now + 1), "This sign-in is paused. Try again in 10 minutes.");
    clearLoginLock("clerk");
    assert.equal(loginLockMessage("clerk", now + 1), "");
  });

  it("lets an accountant open the books and keeps staff passwords off that session", () => {
    assert.equal(reviewBooksSql({ localTrusted: true, role: "VIEWER", text: "delete from invoices" }).ok, true);
    assert.equal(reviewBooksSql({ localTrusted: false, role: "ACCOUNTANT", text: "select id from settings where id = 'company'" }).ok, true);
    assert.equal(reviewBooksSql({ localTrusted: false, role: "ACCOUNTANT", text: "select * from invoices" }).ok, true);
    assert.equal(reviewBooksSql({ localTrusted: false, role: "VIEWER", text: "begin" }).ok, true);
    assert.equal(reviewBooksSql({ localTrusted: false, role: "VIEWER", text: "delete from invoices" }).ok, false);
    assert.equal(reviewBooksSql({ localTrusted: false, role: "ACCOUNTANT", text: "select password_hash from staff_users" }).ok, false);
    assert.equal(reviewBooksSql({ localTrusted: false, role: "ACCOUNTANT", text: "select hi_sec_pin from settings" }).ok, false);
    assert.equal(reviewBooksSql({ localTrusted: false, role: "ACCOUNTANT", text: "update staff_users set name = $1" }).ok, false);
    assert.equal(reviewBooksSql({ localTrusted: false, role: "ADMIN", text: "select password_hash from staff_users" }).ok, true);
    assert.equal(reviewBooksSql({ localTrusted: false, role: "ADMIN", text: "update staff_users set name = $1" }).ok, true);
    const staff = [{ username: "books", password_hash: "hash", hi_sec_pin: "pin", name: "Books" }];
    const accountant = sqlRowsForCaller(staff, { localTrusted: false, role: "ACCOUNTANT" });
    assert.equal("password_hash" in accountant[0], false);
    assert.equal("hi_sec_pin" in accountant[0], false);
    assert.equal(accountant[0].username, "books");
    const adminRows = sqlRowsForCaller(staff, { localTrusted: false, role: "ADMIN" });
    assert.equal(adminRows[0].password_hash, "hash");
    assert.equal(adminRows[0].hi_sec_pin, "pin");
    const localRows = sqlRowsForCaller(staff, { localTrusted: true, role: "VIEWER" });
    assert.equal(localRows[0].password_hash, "hash");
    assert.equal(sqlRowsForCaller(staff, { localTrusted: false, role: "SUPERADMIN" })[0].password_hash, "hash");
    const books = readFileSync(join(ROOT, "desktop", "books-server.mjs"), "utf8");
    const sqlRoute = books.slice(books.indexOf('"/__desktop/sql"'));
    assert.match(sqlRoute.slice(0, 6000), /sqlRowsForCaller/);
    assert.equal(loginMustChange({ must_change_password: false, username: "admin" }), false);
    assert.equal(loginMustChange({ must_change_password: true, username: "clerk" }), true);
    const loginFn = books.slice(books.indexOf("async function loginStaff"), books.indexOf("async function changeStaffPassword"));
    assert.doesNotMatch(loginFn, /pass === "admin"/);
  });

  it("refuses the correct Hi-Sec PIN after five wrong PINs until the pause ends", () => {
    resetHisecLocks();
    const now = Date.UTC(2026, 9, 5);
    for (let i = 0; i < 5; i += 1) assert.equal(reviewHisecAttempt("Admin", false, now).error, "Wrong Hi-Sec PIN");
    assert.equal(hisecLockMessage("admin", now + 1), "This sign-in is paused. Try again in 10 minutes.");
    assert.equal(reviewHisecAttempt("admin", true, now + 1).error, "This sign-in is paused. Try again in 10 minutes.");
    assert.equal(hisecLockMessage("admin", now + 2), "This sign-in is paused. Try again in 10 minutes.");
    const books = readFileSync(join(ROOT, "desktop", "books-server.mjs"), "utf8");
    const verify = books.slice(books.indexOf('"/__desktop/hisec-verify"'), books.indexOf('"/__desktop/sql"'));
    assert.ok(verify.indexOf("hisecLockMessage") >= 0 && verify.indexOf("hisecLockMessage") < verify.indexOf("hiSecPinMatches"));
    const later = now + 10 * 60 * 1000 + 1;
    assert.equal(reviewHisecAttempt("admin", true, later).ok, true);
    assert.equal(recordHisecFailure("admin", later), "Wrong Hi-Sec PIN");
    clearHisecLock("admin");
    assert.equal(hisecLockMessage("admin", later), "");
  });

  it("rejects the next statement after a timed-out save until begin or rollback", () => {
    assert.equal(acceptTimedOutSql("select 1").ok, false);
    assert.equal(acceptTimedOutSql("commit").ok, false);
    assert.equal(acceptTimedOutSql("commit").error, "Your save timed out and was cancelled. Please save again.");
    assert.equal(acceptTimedOutSql("begin").ok, true);
    assert.equal(acceptTimedOutSql("rollback").ok, true);
  });
});

