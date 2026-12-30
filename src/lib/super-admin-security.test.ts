import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { classifySecurityHttp, idleRemainingMs, parseIdleMinutes, securitySessionAction, shouldApplySecurityResult, warnLeadMs, adoptSuperAdminSession, clearSuperAdminAcceptance, readSuperAdminSecurity, refreshSuperAdminSecurity, resetSuperAdminSecurityForTests } from "./super-admin-security.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("inactivity minutes accept 1, 10 and 600 and reject 0, fractions, blank and values above 600", () => {
  assert.equal(parseIdleMinutes(1), 1);
  assert.equal(parseIdleMinutes("10"), 10);
  assert.equal(parseIdleMinutes(600), 600);
  for (const bad of [0, -1, 1.5, "10.5", "", " ", "601", 601, null, undefined]) {
    assert.throws(() => parseIdleMinutes(bad), /1 to 600/);
  }
});

test("warning lead is one minute, or a quarter of a one-minute timeout", () => {
  assert.equal(warnLeadMs(10 * 60_000), 60_000);
  assert.equal(warnLeadMs(60_000), 15_000);
  assert.equal(warnLeadMs(20_000), 5_000);
});

test("inactivity uses the last activity and does not restart when minutes change", () => {
  const start = 1_000_000;
  assert.equal(idleRemainingMs(start, start + 4 * 60_000, 10, false), 6 * 60_000);
  assert.equal(idleRemainingMs(start, start + 4 * 60_000, 5, false), 60_000);
  assert.equal(idleRemainingMs(start, start + 11 * 60_000, 10, false) < 0, true);
  assert.equal(idleRemainingMs(0, start, 10, false), 0);
  assert.equal(idleRemainingMs(start, start + 999 * 60_000, 10, true), Number.POSITIVE_INFINITY);
});

test("password change audits before commit and the browser does not keep the password hash", () => {
  const source = readFileSync(join(ROOT, "src/lib/super-admin-security.ts"), "utf8");
  const begin = source.indexOf('action: "change-begin"');
  const audit = source.indexOf("logSecurityEvent");
  const commit = source.indexOf('action: "change-commit"');
  assert.ok(begin > 0 && audit > begin && commit > audit);
  const viewType = source.slice(source.indexOf("export type SuperAdminSecurity"), source.indexOf("const fallback"));
  assert.doesNotMatch(viewType, /passwordHash/);
  assert.match(source, /sjmr\.superadmin-session/);
  const backup = readFileSync(join(ROOT, "src/lib/local-backup.ts"), "utf8");
  assert.match(backup, /Backup stopped\. The table list could not be read/);
  assert.match(backup, /is not in the backup plan/);
  assert.match(backup, /Required table/);
  assert.match(backup, /could not be read\. Nothing was saved as a complete backup/);
  assert.doesNotMatch(backup.slice(backup.indexOf("export async function exportBooks")), /catch \{[\s\S]{0,120}tables\[table\] = \[\]/);
  const jobs = readFileSync(join(ROOT, "src/lib/server/jobs.ts"), "utf8");
  assert.match(jobs, /requireHiSec/);
});

const SESSION_A = "aaaaaaaaaaaaaaaaaaaa";
const SESSION_B = "bbbbbbbbbbbbbbbbbbbb";

function validBody(extra: Record<string, unknown> = {}) {
  return {
    ok: true,
    reason: "valid",
    view: {
      ready: true,
      idleMinutes: 10,
      idleDisabled: false,
      epoch: 1,
      remainingMs: 600000,
      sessionOk: true,
      ...extra,
    },
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function installSession() {
  const mem = new Map<string, string>();
  const previous = globalThis.sessionStorage;
  globalThis.sessionStorage = {
    getItem: (key: string) => (mem.has(key) ? mem.get(key)! : null),
    setItem: (key: string, value: string) => { mem.set(key, String(value)); },
    removeItem: (key: string) => { mem.delete(key); },
    clear: () => { mem.clear(); },
    key: (index: number) => [...mem.keys()][index] ?? null,
    get length() { return mem.size; },
  };
  return {
    get: (key: string) => mem.get(key) || "",
    restore() {
      if (previous === undefined) delete (globalThis as { sessionStorage?: Storage }).sessionStorage;
      else globalThis.sessionStorage = previous;
    },
  };
}

function installFetch() {
  const pending: Array<{ resolve: (value: Response) => void; reject: (err: unknown) => void }> = [];
  let statusCalls = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("sjmr-desktop.json")) return jsonResponse({ version: "test" });
    const body = init && typeof init.body === "string" ? JSON.parse(init.body) as { action?: string } : {};
    if (body.action !== "status") return jsonResponse({ ok: true, reason: "valid", view: { ready: true, sessionOk: false, idleMinutes: 10, idleDisabled: false, epoch: 1, remainingMs: 0 } });
    statusCalls += 1;
    return new Promise<Response>((resolve, reject) => pending.push({ resolve, reject }));
  }) as typeof fetch;
  return {
    calls: () => statusCalls,
    reply(body: unknown, status = 200) {
      const item = pending.shift();
      if (!item) throw new Error("no status request is waiting");
      item.resolve(jsonResponse(body, status));
    },
    fail() {
      const item = pending.shift();
      if (!item) throw new Error("no status request is waiting");
      item.reject(new TypeError("network down"));
    },
    restore() {
      globalThis.fetch = original;
    },
  };
}

test("SuperAdmin status checks contact the service again, coalesce, and can be retried", async () => {
  const storage = installSession();
  const net = installFetch();
  resetSuperAdminSecurityForTests();
  try {
    adoptSuperAdminSession(SESSION_A);
    const first = refreshSuperAdminSecurity();
    assert.equal(net.calls(), 1);
    net.reply(validBody());
    const firstView = await first;
    assert.equal(firstView.sessionOk, true);
    const second = refreshSuperAdminSecurity();
    assert.equal(net.calls(), 2);
    net.reply(validBody({ remainingMs: 1000 }));
    assert.equal((await second).remainingMs, 1000);

    const left = refreshSuperAdminSecurity();
    const right = refreshSuperAdminSecurity();
    assert.equal(net.calls(), 3);
    net.reply(validBody());
    const both = await Promise.all([left, right]);
    assert.equal(both[0].sessionOk, true);
    assert.equal(both[1].sessionOk, true);

    const rejected = refreshSuperAdminSecurity();
    net.fail();
    await assert.rejects(rejected);
    const retried = refreshSuperAdminSecurity();
    assert.equal(net.calls(), 5);
    net.reply(validBody());
    assert.equal((await retried).phase, "valid");
  } finally {
    resetSuperAdminSecurityForTests();
    net.restore();
    storage.restore();
  }
});

test("revocation after a valid SuperAdmin check is detected", async () => {
  const storage = installSession();
  const net = installFetch();
  resetSuperAdminSecurityForTests();
  try {
    adoptSuperAdminSession(SESSION_A);
    const first = refreshSuperAdminSecurity();
    net.reply(validBody());
    assert.equal((await first).phase, "valid");
    const revoked = refreshSuperAdminSecurity();
    net.reply({ ok: false, reason: "revoked" }, 401);
    await assert.rejects(revoked);
    const view = readSuperAdminSecurity();
    assert.equal(view.phase, "revoked");
    assert.equal(view.sessionOk, false);
    assert.equal(securitySessionAction(view.phase), "sign-out");
    assert.equal(net.calls(), 2);
  } finally {
    resetSuperAdminSecurityForTests();
    net.restore();
    storage.restore();
  }
});

test("logout during an outstanding SuperAdmin check cannot restore the old session", async () => {
  const storage = installSession();
  const net = installFetch();
  resetSuperAdminSecurityForTests();
  try {
    adoptSuperAdminSession(SESSION_A);
    const outstanding = refreshSuperAdminSecurity();
    assert.equal(net.calls(), 1);
    clearSuperAdminAcceptance();
    adoptSuperAdminSession(SESSION_B);
    net.reply(validBody());
    const stale = await outstanding;
    assert.equal(stale.sessionOk, false);
    assert.equal(storage.get("sjmr.superadmin-session"), SESSION_B);
    const next = refreshSuperAdminSecurity();
    assert.equal(net.calls(), 2);
    net.reply(validBody());
    const fresh = await next;
    assert.equal(fresh.sessionOk, true);
    assert.equal(fresh.phase, "valid");
    assert.equal(storage.get("sjmr.superadmin-session"), SESSION_B);
  } finally {
    resetSuperAdminSecurityForTests();
    net.restore();
    storage.restore();
  }
});

test("disabled inactivity plus an outage recovers without signing out", async () => {
  const storage = installSession();
  const net = installFetch();
  resetSuperAdminSecurityForTests();
  try {
    adoptSuperAdminSession(SESSION_A);
    const first = refreshSuperAdminSecurity();
    net.reply(validBody({ idleDisabled: true, remainingMs: 600000 }));
    const open = await first;
    assert.equal(open.phase, "valid");
    assert.equal(open.idleDisabled, true);
    const failed = refreshSuperAdminSecurity();
    net.fail();
    await assert.rejects(failed);
    const paused = readSuperAdminSecurity();
    assert.equal(paused.phase, "unavailable");
    assert.equal(paused.idleDisabled, true);
    assert.equal(securitySessionAction(paused.phase), "pause");
    assert.equal(storage.get("sjmr.superadmin-session"), SESSION_A);
    const retry = refreshSuperAdminSecurity();
    net.reply(validBody({ idleDisabled: true }));
    const recovered = await retry;
    assert.equal(recovered.phase, "valid");
    assert.equal(recovered.sessionOk, true);
    assert.equal(recovered.idleDisabled, true);
    assert.equal(storage.get("sjmr.superadmin-session"), SESSION_A);
    assert.equal(net.calls(), 3);
  } finally {
    resetSuperAdminSecurityForTests();
    net.restore();
    storage.restore();
  }
});

