// Fix 292: request health (the Reconnecting bar), reads asked again after a lost answer or a hung connection, writes never cut off by a timer,
// the company pictures sent once instead of with every "me" answer, and no whole-books login backup from a PC that works on the main PC's books.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { imagesTagOf, ME_IMAGE_FIELDS } from "./me-images.ts";
import { connectionTrouble, getRequestHealth, resetRequestHealth, SLOW_MS, subscribeRequestHealth, trackRequest } from "./request-health.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("request health: slow after SLOW_MS, failed on a network error, healthy again after one answer", async () => {
  resetRequestHealth();
  let notes = 0;
  const off = subscribeRequestHealth(() => { notes += 1; });
  assert.equal(connectionTrouble(), false);
  const fail = trackRequest();
  fail(false);
  assert.deepEqual(getRequestHealth(), { slow: false, failed: true });
  assert.equal(connectionTrouble(), true);
  trackRequest()(true);
  assert.equal(connectionTrouble(), false, "one answer clears the bar");
  // a slow request
  const realSet = globalThis.setTimeout;
  const timers: Array<() => void> = [];
  globalThis.setTimeout = ((fn: () => void, ms?: number) => { if (ms === SLOW_MS) { timers.push(fn); return 0 as never; } return realSet(fn, ms); }) as never;
  try {
    const done = trackRequest();
    timers[0]();
    assert.deepEqual(getRequestHealth(), { slow: true, failed: false });
    done(true);
    assert.equal(connectionTrouble(), false);
  } finally {
    globalThis.setTimeout = realSet;
  }
  assert.ok(notes >= 4);
  off();
  resetRequestHealth();
});

test("a read that never answers is cut off and asked again; a write is never cut off by a timer", async () => {
  const realFetch = globalThis.fetch;
  const hadWindow = "window" in globalThis;
  (globalThis as { window?: unknown }).window = { sessionStorage: { getItem: () => null } };
  const client = await import("./server-fn-client.ts");
  client.setServerBooksCheck(async () => true);
  client.setReadRetryDelays([1, 1]);
  const signals: Array<AbortSignal | undefined> = [];
  const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
  globalThis.fetch = (async (url: string, init?: { body?: string; signal?: AbortSignal }) => {
    if (String(url).includes("fn-status")) return ok({ mode: "all", names: ["t.read", "t.write"] });
    signals.push(init?.signal);
    return ok({ ok: true, value: 1 });
  }) as never;
  try {
    client.forgetFnStatus();
    await client.callOnMainPc("t.read", "GET", null, "u1");
    await client.callOnMainPc("t.write", "POST", {}, "u1", "abcdefghijklmnopqrstuvwxyz");
    assert.ok(signals[0], "a read carries an abort signal");
    assert.equal(signals[1], undefined, "a write has no abort signal: the save may already be running");
    assert.equal(client.READ_TIMEOUT_MS, 45_000);
  } finally {
    globalThis.fetch = realFetch;
    client.setReadRetryDelays(null);
    client.setServerBooksCheck(null);
    client.forgetFnStatus();
    if (!hadWindow) delete (globalThis as { window?: unknown }).window;
  }
});

test("the pictures tag changes with any picture and is the same for the same pictures", () => {
  const base: Record<string, unknown> = { company_name: "A", logo_url: "data:image/png;base64,AAAA", stamp_url: "x", signature_url: "y", software_logo_url: "", software_icon_url: "" };
  const t = imagesTagOf(base);
  assert.equal(imagesTagOf({ ...base, company_name: "B" }), t, "other settings do not change the tag");
  for (const key of ME_IMAGE_FIELDS) assert.notEqual(imagesTagOf({ ...base, [key]: `${String(base[key] ?? "")}z` }), t, key);
});

test("wiring: getMe leaves the pictures out when the window holds them, the window merges them back, bar mounted, client login backup skipped", () => {
  const masters = read("src/lib/server/masters.ts");
  assert.match(masters, /imagesOmitted: true/);
  assert.match(masters, /data\.imagesTag && data\.imagesTag === imagesTag/);
  const useApp = read("src/lib/use-app.ts");
  assert.match(useApp, /Object\.assign\(me\.settings as Record<string, unknown>, heldImages\.values\)/);
  assert.match(read("src/components/app-shell.tsx"), /<ConnectionBar \/>/);
  const backup = read("src/lib/db-manage.ts");
  assert.match(backup, /isClientOfMainPc\(\)\) return;/);
  const client = read("src/lib/server-fn-client.ts");
  assert.match(client, /isRead \? readRetryDelaysMs/);
  assert.match(client, /\.\.\.\(ctrl \? \{ signal: ctrl\.signal \} : \{\}\)/);
});
