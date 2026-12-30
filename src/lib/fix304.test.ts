import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { VPN_BEST_MBPS, benchmarkOf, levelOf, speedScore } from "./speed-test.ts";

test("benchmark compares the slower of download and upload with the best case of the route", () => {
  assert.deepEqual(benchmarkOf({ downMbps: 1, upMbps: 4, path: { kind: "direct" } }), { pct: 50, refMbps: VPN_BEST_MBPS.direct, route: "direct" });
  assert.deepEqual(benchmarkOf({ downMbps: 1, upMbps: 8, path: { kind: "relay" } }), { pct: 50, refMbps: VPN_BEST_MBPS.relay, route: "relay" });
  assert.equal(benchmarkOf({ downMbps: 400, upMbps: 300 })?.pct, 100);
  assert.equal(benchmarkOf({ downMbps: null, upMbps: null }), null);
});

test("receipt and payment lists order the same day by number, newest number first", () => {
  const sales = readFileSync(new URL("./server/sales.ts", import.meta.url), "utf8");
  const purch = readFileSync(new URL("./server/purchases.ts", import.meta.url), "utf8");
  assert.match(sales, /r\.receipt_date desc nulls last, coalesce\(nullif\(regexp_replace\(coalesce\(r\.receipt_no::text/);
  assert.match(purch, /p\.payment_date desc nulls last, coalesce\(nullif\(regexp_replace\(coalesce\(p\.payment_no::text/);
});

test("512 kbit/s is a good score and 2 Mbit/s the top", () => {
  assert.ok(speedScore(0.5) >= 65 && levelOf(speedScore(0.5)) === "good");
  assert.equal(speedScore(2), 100);
  assert.equal(speedScore(0.05), 0);
});
