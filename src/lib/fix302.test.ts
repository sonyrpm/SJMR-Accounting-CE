// Fix 302: the rating rules and the runner of the network speed test.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { jitter, levelOf, mbps, median, readSpeedHistory, rttScore, runSpeedTest, speedScore, speedVerdict, writeSpeedHistory, type SpeedResult } from "./speed-test.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const base: SpeedResult = { at: "2026-11-12T10:00:00Z", rttMs: 80, dbMs: 5, jitterMs: 10, lost: 0, pings: 8, downMbps: 25, upMbps: 12 };

test("scores fall as the response gets slower and rise with the speed", () => {
  assert.ok(rttScore(50) > rttScore(300));
  assert.ok(rttScore(300) > rttScore(900));
  assert.equal(rttScore(5000), 0);
  assert.ok(speedScore(30) >= speedScore(3));
  assert.ok(speedScore(3) > speedScore(0.3));
  assert.equal(speedScore(0.05), 0);
});

test("a fast line is green, a slow one is red, and the weakest part decides", () => {
  assert.equal(speedVerdict(base).level, "great");
  assert.equal(speedVerdict(base).cause, "none");
  const slowNet = speedVerdict({ ...base, rttMs: 1800, downMbps: 0.3, upMbps: 0.2 });
  assert.ok(slowNet.level === "slow" || slowNet.level === "bad");
  assert.equal(slowNet.cause, "network");
  // fast download but very slow response: still slow
  assert.notEqual(speedVerdict({ ...base, rttMs: 2200, downMbps: 50 }).level, "great");
  assert.equal(levelOf(90), "great");
  assert.equal(levelOf(10), "bad");
});

test("it says when the main PC itself is the slow part, and when nothing answers", () => {
  const busy = speedVerdict({ ...base, rttMs: 1500, dbMs: 2500 });
  assert.equal(busy.cause, "main-pc");
  const none = speedVerdict({ ...base, lost: 8 });
  assert.equal(none.level, "bad");
  assert.equal(none.cause, "offline");
  assert.equal(none.score, 0);
  // lost requests pull the score down
  assert.ok(speedVerdict({ ...base, lost: 3 }).score < speedVerdict(base).score);
});

test("helpers: median, jitter, Mbit/s", () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(jitter([100, 100, 100]), 0);
  assert.equal(jitter([100, 200]), 100);
  assert.equal(Math.round(mbps(1_000_000, 1000) * 100) / 100, 8);
  assert.equal(mbps(0, 10), 0);
});

test("the runner times pings, download and upload with a fake main PC", async () => {
  const calls: string[] = [];
  const fake = async (url: string, init?: RequestInit) => {
    calls.push(url.split("?")[0]);
    if (url.includes("speed-ping")) return new Response(JSON.stringify({ ok: true, dbMs: url.includes("db=1") ? 7.5 : null }));
    if (url.includes("speed-down")) return new Response(new Uint8Array(128 * 1024));
    return new Response(JSON.stringify({ ok: true, bytes: (init?.body as Uint8Array).length }));
  };
  const steps: string[] = [];
  const result = await runSpeedTest(fake, {}, (s) => { if (!steps.includes(s)) steps.push(s); }, () => "T");
  assert.equal(result.at, "T");
  assert.equal(result.lost, 0);
  assert.equal(result.dbMs, 7.5);
  assert.ok(result.downMbps != null && result.downMbps > 0);
  assert.ok(result.upMbps != null && result.upMbps > 0);
  assert.deepEqual(steps, ["response", "download", "upload"]);
  assert.equal(calls.filter((c) => c.endsWith("speed-ping")).length, 8);
});

test("when nothing answers the runner stops after the pings", async () => {
  let n = 0;
  const dead = async () => {
    n += 1;
    throw new Error("network down");
  };
  const result = await runSpeedTest(dead, {}, undefined, () => "T");
  assert.equal(result.lost, 8);
  assert.equal(result.downMbps, null);
  assert.equal(n, 8);
});

test("history is kept small and a broken store is ignored", () => {
  const mem: Record<string, string> = {};
  const store = { getItem: (k: string) => mem[k] ?? null, setItem: (k: string, v: string) => { mem[k] = v; } };
  writeSpeedHistory(Array.from({ length: 12 }, (_, i) => ({ ...base, at: String(i) })), store);
  assert.equal(readSpeedHistory(store).length, 8);
  assert.deepEqual(readSpeedHistory({ getItem: () => { throw new Error("blocked"); } }), []);
});

test("the speed test card is not in Settings", () => {
  assert.doesNotMatch(read("src/routes/_authed/settings.tsx"), /SpeedTestCard/);
  const card = read("src/components/speed-test-card.tsx");
  assert.match(card, /Network speed test/);
  assert.match(card, /role="img"/);
});
