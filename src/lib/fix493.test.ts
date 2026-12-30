import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { BACKUP_IDLE_MS, BACKUP_MAX_DEFER_MS, backupMayRun } from "./perf-guard.ts";

const read = (file: string) => readFileSync(new URL("../../" + file, import.meta.url), "utf8");

test("a timed backup also waits for another PC's save, and still runs after five minutes", () => {
  const now = 1_000_000;
  const fresh = now - 1_000;
  const old = now - BACKUP_IDLE_MS - 1;
  assert.equal(backupMayRun({ now, lastInputAt: 0, deferredSince: null, lastHostWriteAt: fresh }).run, false);
  assert.equal(backupMayRun({ now, lastInputAt: 0, deferredSince: null, hostBusy: true }).run, false);
  assert.equal(backupMayRun({ now, lastInputAt: 0, deferredSince: null, lastHostWriteAt: old }).run, true);
  assert.equal(backupMayRun({ now, lastInputAt: 0, deferredSince: null, lastHostWriteAt: now + 5_000 }).run, true);
  const waited = backupMayRun({ now: now + BACKUP_MAX_DEFER_MS, lastInputAt: now + BACKUP_MAX_DEFER_MS, deferredSince: now, hostBusy: true });
  assert.equal(waited.run, true);
  assert.equal(waited.deferredSince, null);
});

test("the main PC asks the books, and a staff window does not take the copy", () => {
  const server = read("desktop/books-server.mjs");
  const manage = read("src/lib/db-manage.ts");
  assert.match(server, /export function sqlWritesRows/);
  assert.match(server, /if \(sqlWritesRows\(text\)\) lastWriteAt = Date\.now\(\)/);
  assert.match(server, /pathname === "\/__desktop\/books-quiet"/);
  assert.match(server, /lastWriteAt = 0/);
  assert.match(manage, /lastHostWriteAt: host\.lastWriteAt/);
  assert.match(manage, /isClientOfMainPc/);
  assert.match(manage, /if \(!gate\.run\) return/);
  assert.doesNotMatch(server.slice(server.indexOf("export function sqlWritesRows"), server.indexOf("export function booksQuiet")), /select/);
});

test("restarting scheduled backups cancels the old startup timer and concurrent ticks share one copy", async () => {
  const ts = await import("typescript");
  const vm = await import("node:vm");
  const source = read("src/lib/db-manage.ts");
  const start = source.indexOf("export function startAutoBackupLoop()");
  const fn = source.slice(start).replaceAll("export function", "function").replaceAll("export async function", "async function")
    .replaceAll('await import("@/lib/server-fn-client")', "await loadClient()")
    .replace('await import("@/lib/resource-guard")', "await loadResource()");
  const timers = new Map<number, () => void>();
  let timerId = 0, hostCalls = 0, copies = 0;
  let answer: (value: { busy: boolean; lastWriteAt: number }) => void = () => {};
  const quiet = new Promise<{ busy: boolean; lastWriteAt: number }>(resolve => { answer = resolve; });
  const context = vm.createContext({
    window: {
      setTimeout: (fn: () => void) => { timers.set(++timerId, fn); return timerId; },
      clearTimeout: (id: number) => { timers.delete(id); },
      setInterval: () => ++timerId,
      clearInterval() {}, addEventListener() {},
    },
    Date, BACKUP_START_DELAY_MS: 120000, noteBackupInput() {},
    loadClient: async () => ({ isClientOfMainPc: async () => false }),
    loadResource: async () => ({ heavyJobBlocked: async () => "" }),
    localStorage: { getItem: () => null, setItem() {} },
    loginBackupDayKey: () => "one-day",
    setTimeout: (fn: () => void) => { fn(); return 0; },
    openCompanyId: async () => "one",
    readSchedule: () => ({ enabled: true, hours: 1, lastAt: "" }),
    hostBackupQuiet: () => { hostCalls++; return quiet; },
    backupMayRun, claimBackup: () => true, AUTO_BACKUP_NOTE: "", withWait: (_text: string, work: () => Promise<unknown>) => work(), saveBackupToVault: async () => { copies++; }, writeSchedule() {},
  });
  const code = ts.transpileModule(`let loopTimer, backupStartTimer, backupInputWatch = false, backupRunning = false, backupCompanyId = "", backupDeferredSince = null, lastInputAt = 0;\n${fn}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInContext(code, context);
  vm.runInContext("startAutoBackupLoop(); startAutoBackupLoop();", context);
  assert.equal(timers.size, 1, "a restart must leave only one pending startup check");
  const tick = [...timers.values()][0];
  tick(); tick();
  await vm.runInContext("maybeDailyLoginBackup()", context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(hostCalls, 1, "reserve the scheduled job before awaiting the host");
  answer({ busy: false, lastWriteAt: 0 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(copies, 1);
});


test("an unanswered host quiet check is bounded and falls back to taking the safety copy", async () => {
  const ts = await import("typescript");
  const vm = await import("node:vm");
  const source = read("src/lib/db-manage.ts");
  const start = source.indexOf("async function hostBackupQuiet()");
  const fn = source.slice(start, source.indexOf("export function startAutoBackupLoop", start));
  let timeout = 0;
  let sentSignal: AbortSignal | undefined;
  const signal = AbortSignal.abort();
  const context = vm.createContext({
    desktopBackupHeaders: async () => ({}),
    AbortSignal: { timeout: (ms: number) => { timeout = ms; return signal; } },
    fetch: async (_url: string, init: { signal: AbortSignal }) => {
      sentSignal = init.signal;
      throw new Error("host did not answer");
    },
  });
  vm.runInContext(ts.transpileModule(fn, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context);
  const result = await vm.runInContext("hostBackupQuiet()", context);
  assert.equal(timeout, 5000);
  assert.equal(sentSignal, signal);
  assert.equal(result.busy, false);
  assert.equal(result.lastWriteAt, 0);
});
