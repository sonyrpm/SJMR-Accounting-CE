// The memory limit for reports and PDF is 95 % and a choice on each computer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DEFAULT_LOAD_LIMITS, heavyJobBlocked, LOAD_LIMITS_KEY, loadVerdict, readLoadLimits, writeLoadLimits } from "./resource-guard.ts";

const store = (start: Record<string, string> = {}) => {
  const data = { ...start };
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), removeItem: (k: string) => void delete data[k] };
};

test("reports start up to 95 % memory; another limit, or none, can be chosen", () => {
  assert.deepEqual(readLoadLimits(store()), { memory: 95, cpu: 80 });
  assert.equal(loadVerdict({ memoryPct: 88, cpuPct: 20 }), "", "this was refused before");
  const s = store();
  assert.equal(writeLoadLimits(s, { memory: 0, cpu: 90 }), true);
  assert.deepEqual(readLoadLimits(s), { memory: 0, cpu: 90 });
  assert.equal(loadVerdict({ memoryPct: 99.5, cpuPct: 85 }, readLoadLimits(s)), "");
  assert.match(loadVerdict({ memoryPct: 86 }, { memory: 85, cpu: 0 }), /limit 85%.*Settings > Display > This computer/);
  assert.match(loadVerdict({ heapPct: 90 }, { memory: 0, cpu: 0 }), /window is nearly full/, "the window protects itself");
  writeLoadLimits(s, { ...DEFAULT_LOAD_LIMITS });
  assert.equal(s.data[LOAD_LIMITS_KEY], undefined, "the standard is not stored");
});

test("damaged or blocked storage falls back to the standard", () => {
  for (const bad of ["{", "null", '"x"', '{"memory":5,"cpu":"80"}', '{"memory":1000}']) assert.deepEqual(readLoadLimits(store({ [LOAD_LIMITS_KEY]: bad })), DEFAULT_LOAD_LIMITS, bad);
  assert.deepEqual(readLoadLimits({ getItem: () => { throw new Error("blocked"); } }), DEFAULT_LOAD_LIMITS);
  assert.equal(writeLoadLimits({ setItem: () => { throw new Error("blocked"); }, removeItem: () => {} }, { memory: 80, cpu: 80 }), false);
});

test("the guard before every report reads the choice of this computer", async (t) => {
  const s = store();
  const g = globalThis as unknown as { window?: unknown };
  const before = g.window;
  t.after(() => { g.window = before; });
  g.window = { localStorage: s, sjmrOffice: { resourceStatus: async () => ({ memoryPct: 92, cpuPct: 10 }) } };
  assert.equal(await heavyJobBlocked(), "");
  writeLoadLimits(s, { memory: 90, cpu: 80 });
  assert.match(await heavyJobBlocked(), /memory 92%, limit 90%/);
  const page = readFileSync(new URL("../components/display-settings.tsx", import.meta.url), "utf8");
  assert.match(page, /scope="pc">[\s\S]*<LoadLimitCard \/>[\s\S]*?<\/ScopeCard>/);
});
