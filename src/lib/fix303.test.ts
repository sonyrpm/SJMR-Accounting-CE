// Fix 303: the automatic check after sign-in, the route (direct / relay) words, and the quick test.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { AUTO_EVERY_MS, autoSpeedDue, autoSpeedOn, setAutoSpeed, speedNotice } from "./auto-speed.ts";
import { pathWords, runSpeedTest, speedVerdict, type SpeedResult } from "./speed-test.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const base: SpeedResult = { at: "2026-11-12T10:00:00Z", rttMs: 80, dbMs: 5, jitterMs: 10, lost: 0, pings: 5, downMbps: null, upMbps: null };

test("a good connection says nothing; a slow one says so, with the response time and the relay", () => {
  assert.equal(speedNotice(base), null);
  const slow = speedNotice({ ...base, rttMs: 1700, path: { kind: "relay", relay: "fra" } });
  assert.ok(slow);
  assert.match(slow!.title, /slow/i);
  assert.match(slow!.body, /1\.7 s/);
  assert.match(slow!.body, /relay fra/);
  assert.match(slow!.body, /network/i);
});

test("a busy main PC is named, and no answer has its own text", () => {
  const busy = speedNotice({ ...base, rttMs: 1500, dbMs: 3000 });
  assert.match(busy!.body, /main PC is busy/i);
  const none = speedNotice({ ...base, lost: 5 });
  assert.equal(none!.title, "No answer from the main PC");
});

test("the relay is part of the advice when the connection is not good", () => {
  const v = speedVerdict({ ...base, rttMs: 1500, path: { kind: "relay", relay: "dxb" } });
  assert.match(v.advice, /relay server/);
  assert.doesNotMatch(speedVerdict({ ...base, rttMs: 1500, path: { kind: "direct" } }).advice, /relay server/);
});

test("route words for every kind", () => {
  assert.equal(pathWords({ kind: "direct" }).value, "Direct");
  assert.equal(pathWords({ kind: "direct" }).good, true);
  assert.equal(pathWords({ kind: "relay", relay: "fra" }).hint, "through relay fra");
  assert.equal(pathWords({ kind: "relay" }).good, false);
  assert.equal(pathWords({ kind: "lan" }).good, true);
  assert.equal(pathWords(undefined).value, "–");
});

test("the automatic check runs at most every 30 minutes and can be switched off", () => {
  const t0 = 1_700_000_000_000;
  assert.equal(autoSpeedDue(0, t0), true);
  assert.equal(autoSpeedDue(t0, t0 + AUTO_EVERY_MS - 1), false);
  assert.equal(autoSpeedDue(t0, t0 + AUTO_EVERY_MS), true);
  assert.equal(autoSpeedDue(t0 + 5000, t0), true); // the clock went back
  const mem: Record<string, string> = {};
  const store = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v; } };
  assert.equal(autoSpeedOn(store), true);
  setAutoSpeed(false, store);
  assert.equal(autoSpeedOn(store), false);
  setAutoSpeed(true, store);
  assert.equal(autoSpeedOn(store), true);
  assert.equal(autoSpeedOn({ getItem: () => { throw new Error("blocked"); } }), true);
});

test("the quick test sends five tiny requests, no transfer, and keeps the route", async () => {
  const calls: string[] = [];
  const fake = async (url: string) => {
    calls.push(url.split("?")[0]);
    return new Response(JSON.stringify({ ok: true, dbMs: 4, path: { kind: "relay", relay: "fra" } }));
  };
  const result = await runSpeedTest(fake, {}, undefined, () => "T", { quick: true });
  assert.equal(calls.length, 5);
  assert.ok(calls.every((c) => c.endsWith("speed-ping")));
  assert.equal(result.pings, 5);
  assert.equal(result.downMbps, null);
  assert.deepEqual(result.path, { kind: "relay", relay: "fra" });
  // the full test still runs 8 pings + download + upload
  const full = await runSpeedTest(async (url: string) => (url.includes("speed-down") ? new Response(new Uint8Array(1024)) : new Response(JSON.stringify({ ok: true }))), {}, undefined, () => "T");
  assert.equal(full.pings, 8);
});

test("the route comes from the last ping that knows it", async () => {
  let n = 0;
  const kinds = [{ kind: "idle" }, { kind: "idle" }, { kind: "relay", relay: "fra" }, { kind: "idle" }, { kind: "idle" }];
  const fake = async () => new Response(JSON.stringify({ ok: true, dbMs: 4, path: kinds[n++] }));
  const result = await runSpeedTest(fake, {}, undefined, () => "T", { quick: true });
  assert.deepEqual(result.path, { kind: "relay", relay: "fra" });
});

test("wiring: the notice is mounted in the app, only for client windows, with a switch in the card", () => {
  assert.match(read("src/components/app-shell.tsx"), /<SpeedNotice \/>/);
  const notice = read("src/components/speed-notice.tsx");
  assert.match(notice, /isClientOfMainPc/);
  assert.match(notice, /autoSpeedOn\(\)/);
  assert.match(notice, /quick: true/);
  const card = read("src/components/speed-test-card.tsx");
  assert.match(card, /setAutoSpeed/);
  assert.match(card, /label="Route"/);
});
