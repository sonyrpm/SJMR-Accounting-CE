import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { backupNameSlug, booksFileName } from "./local-backup.ts";
import { companyRequest } from "./companies.ts";
import { loginBackupDayKey, otherCompanyRestoreError, readSchedule, vaultRowsForCompany, writeSchedule, backupSettingsName } from "./db-manage.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("a backup file name starts with the company", () => {
  assert.equal(backupNameSlug("Acme Trading"), "Acme-Trading");
  assert.equal(backupNameSlug("Acme / Trading #2"), "Acme-Trading-2");
  assert.equal(backupNameSlug("  ---  "), "Company");
  const when = new Date("2026-10-05T10:16:00.000Z");
  assert.equal(booksFileName("Acme Trading", when), "Acme-Trading-backup-2026-10-05T10-16-00.sjmr.bak");
  assert.equal(booksFileName("North Shop", when), "North-Shop-backup-2026-10-05T10-16-00.sjmr.bak");
  assert.equal(booksFileName(undefined, when), "sjmr-books-2026-10-05.json");
  const vault = read("src/lib/db-manage.ts");
  assert.match(vault, /booksFileName\(company \|\| "Company"/);
  const books = read("desktop/books-server.mjs");
  assert.doesNotMatch(books, /src\/lib/);
  assert.match(books, /await importBooks\(body\)/);
  assert.doesNotMatch(books, /importBooks\([^)]*path/);
});

test("sign-in and the companies page can switch and create", () => {
  const login = read("src/components/login-form.tsx");
  assert.match(login, /Switch company/);
  const route = read("src/routes/login.tsx");
  assert.match(route, /The company was changed\. Sign in again\./);
  assert.match(route, /sjmr\.company-changed/);
  const page = read("src/routes/_authed/companies.tsx");
  assert.match(page, /window\.location\.assign\("\/login"\)/);
  assert.match(login, /companyName/);
  assert.match(page, /Create new company/);
  assert.match(page, /Restore a backup into this new company/);
  assert.match(page, /Open/);
  const client = read("src/lib/companies.ts");
  assert.match(client, /ensureAuthReady/);
  assert.match(client, /applyNewCompanyDefaults/);
  assert.match(client, /\/__desktop\/companies\/confirm/);
  assert.match(client, /\/__desktop\/companies\/abort/);
  const shell = read("src/components/app-shell.tsx");
  assert.match(shell, /name: "Companies", href: "\/companies"/);
  assert.match(shell, /companyChanged/);
});

test("switch and create do not ask for a Hi-Sec PIN and the new company gets admin", () => {
  const books = read("desktop/books-server.mjs");
  const gate = books.slice(books.indexOf("async function gateCompanyChange"), books.indexOf("async function creatingAdminRow"));
  assert.match(gate, /requestHostTrusted/);
  assert.match(gate, /"ADMIN"/);
  assert.match(gate, /"SUPERADMIN"/);
  assert.doesNotMatch(gate, /hiSecPinMatches|hisecLockMessage|reviewHisecAttempt/);
  const form = read("src/components/login-form.tsx");
  assert.doesNotMatch(form, /switchPin/);
  assert.match(form, /Admin username/);
  assert.match(form, /Password/);
  const page = read("src/routes/_authed/companies.tsx");
  assert.doesNotMatch(page, /askHiSecPin/);
  const client = read("src/lib/companies.ts");
  const start = client.indexOf("async function saveNewCompanyProfile");
  const finish = client.slice(start, client.indexOf("export async function finishNewCompany", start));
  const defaults = finish.indexOf("applyNewCompanyDefaults(sql)");
  assert.ok(defaults >= 0 && defaults < finish.indexOf("ensureLocalAdmin(sql, { desktopMain: true })"));
  assert.match(client.slice(client.indexOf("export async function finishNewCompany")), /await saveNewCompanyProfile\(profile\)/);
});

test("another window leaves for sign-in when the open company changes", () => {
  const shell = read("src/components/app-shell.tsx");
  const watch = shell.slice(shell.indexOf("booksStatus"), shell.indexOf("const [open, setOpen]"));
  assert.match(watch, /companyId/);
  assert.match(watch, /sjmr\.company-changed/);
  assert.match(watch, /clearLocalUser\(\{ quiet: true \}\)/);
  assert.match(watch, /window\.location\.assign\("\/login"\)/);
  assert.match(watch, /25000/);
  assert.doesNotMatch(watch, /netSessionId/);
  const books = read("desktop/books-server.mjs");
  const named = books.slice(books.indexOf("function withCompanyName"), books.indexOf("export async function booksStatus"));
  assert.match(named, /companyId: String\(reg\?\.active \|\| ""\)/);
  assert.match(named, /writeCompanyRegistry/);
  assert.match(named, /settingsCompanyName/);
  const seed = read("src/lib/ensure-seed.ts");
  assert.match(seed, /const needDemo = Boolean\(opts\?\.brandNew\) && !opts\?\.empty && !isLanSql\(sql\)/);
});

test("the window creating a company can wait and other windows still sign out", () => {
  const page = read("src/routes/_authed/companies.tsx");
  const start = page.slice(page.indexOf("const startCreate"), page.indexOf("const finish"));
  const finish = page.slice(page.indexOf("const finish"), page.indexOf("const restore"));
  const restoreAt = page.indexOf("const restore");
  const restore = page.slice(restoreAt, page.indexOf("if (!allowed)", restoreAt));
  const ready = page.slice(page.indexOf('step === "ready"'));
  assert.ok(start.indexOf('sessionStorage.setItem("sjmr.expect-company", "creating")') < start.indexOf("await companyRequest"));
  assert.ok(start.indexOf("await companyRequest") < start.indexOf('sessionStorage.setItem("sjmr.expect-company", created.id || "")'));
  assert.match(start, /sessionStorage\.removeItem\("sjmr\.expect-company"\)/);
  assert.match(finish, /sessionStorage\.removeItem\("sjmr\.expect-company"\)/);
  assert.match(restore, /sessionStorage\.removeItem\("sjmr\.expect-company"\)/);
  assert.match(ready, /sessionStorage\.removeItem\("sjmr\.expect-company"\)/);
  const shell = read("src/components/app-shell.tsx");
  const watch = shell.slice(shell.indexOf("booksStatus"), shell.indexOf("const [open, setOpen]"));
  const accept = watch.indexOf('if (sessionStorage.getItem("sjmr.expect-company"))');
  const leave = watch.indexOf('window.location.assign("/login")');
  assert.ok(accept >= 0 && accept < leave);
  assert.match(watch.slice(accept, leave), /seen = id/);
  assert.doesNotMatch(watch.slice(accept, leave), /=== id/);
  assert.match(watch, /clearLocalUser\(\{ quiet: true \}\)/);
  assert.match(watch, /25000/);
  const route = read("src/routes/login.tsx");
  const pendingAt = route.indexOf("books?.pending");
  const licenceAt = route.indexOf("office.status");
  assert.ok(pendingAt >= 0 && pendingAt < licenceAt);
  assert.match(route, /PendingCompanySetup/);
  const form = read("src/components/login-form.tsx");
  assert.match(form, /A new company is being set up/);
  assert.match(form, /PendingCompanySetup/);
});

test("expect-company is cleared after Finish, Cancel, and a normal sign-in", () => {
  const card = read("src/components/pending-company.tsx");
  const finishAt = card.indexOf("finishNewCompany");
  const cancelAt = card.indexOf("abortNewCompany");
  const finishClear = card.indexOf('sessionStorage.removeItem("sjmr.expect-company")', finishAt);
  const cancelClear = card.indexOf('sessionStorage.removeItem("sjmr.expect-company")', cancelAt);
  assert.ok(finishClear > finishAt && finishClear < card.indexOf("window.location.reload()", finishAt));
  assert.ok(cancelClear > cancelAt && cancelClear < card.indexOf("window.location.reload()", cancelAt));
  const route = read("src/routes/login.tsx");
  const loginPending = route.indexOf("books?.pending");
  const loginClear = route.indexOf('sessionStorage.removeItem("sjmr.expect-company")', loginPending);
  assert.ok(loginClear > loginPending && loginClear < route.indexOf("office.status", loginPending));
  const signIn = read("src/components/app-shell.tsx").slice(read("src/components/app-shell.tsx").indexOf("function DesktopSignIn"));
  const deskPending = signIn.indexOf("books?.pending");
  const deskClear = signIn.indexOf('sessionStorage.removeItem("sjmr.expect-company")', deskPending);
  assert.ok(deskClear > deskPending && deskClear < signIn.indexOf("desk.status", deskPending));
});

test("a company request sends the SuperAdmin session from the main PC", async () => {
  const previousWindow = (globalThis as { window?: unknown }).window;
  const previousFetch = globalThis.fetch;
  const headersOf = async (session: string | null | "throw") => {
    let seen: Record<string, string> = {};
    (globalThis as { window?: unknown }).window = {
      sessionStorage: {
        getItem(key: string) {
          if (session === "throw") throw new Error("blocked");
          return key === "sjmr.superadmin-session" ? session : null;
        },
      },
    };
    globalThis.fetch = async (_url, init) => {
      seen = (init?.headers || {}) as Record<string, string>;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    await companyRequest("/__desktop/companies/create", { name: "Acme", pin: "0000" });
    return seen;
  };
  try {
    const signedIn = await headersOf("sess-super");
    assert.equal(signedIn["x-sjmr-superadmin-session"], "sess-super");
    const signedOut = await headersOf(null);
    assert.equal(signedOut["x-sjmr-superadmin-session"], undefined);
    const blocked = await headersOf("throw");
    assert.equal(blocked["x-sjmr-superadmin-session"], undefined);
  } finally {
    (globalThis as { window?: unknown }).window = previousWindow;
    globalThis.fetch = previousFetch;
  }
});
