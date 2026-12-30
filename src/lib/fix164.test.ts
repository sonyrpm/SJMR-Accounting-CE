import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadVerdict, printSizeVerdict, PRINT_MAX_HTML_CHARS } from "./resource-guard.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("Fix 164: the full audit has no Print / PDF button, only the Excel export, and the export goes through the guard", () => {
  const desk = read("src/components/auditor-desk.tsx");
  assert.doesNotMatch(desk, /Print \/ PDF<\/Button>/);
  assert.doesNotMatch(desk, /printHtml/);
  assert.match(desk, /Export full report/);
  assert.ok(desk.indexOf("heavyJobBlocked()") < desk.indexOf('downloadExcel("SJMR-Auditor-Full-Check"'), "guard runs before the Excel export");
});

test("Fix 164: a heavy job is refused above 80 % memory or processor, allowed when the numbers are unknown", () => {
  assert.equal(loadVerdict({ memoryPct: 55, cpuPct: 40 }), "");
  assert.equal(loadVerdict({ memoryPct: 80, cpuPct: 80 }), "", "exactly 80 is still allowed");
  assert.match(loadVerdict({ memoryPct: 81, cpuPct: 10 }), /memory 81%.*Nothing was started/);
  assert.match(loadVerdict({ memoryPct: 10, cpuPct: 93 }), /processor 93%/);
  assert.match(loadVerdict({ heapPct: 88 }), /program memory 88%/);
  assert.equal(loadVerdict({}), "", "unknown numbers never block work");
  assert.equal(loadVerdict({ memoryPct: Number.NaN }), "");
});

test("Fix 164: a document too large for one print is refused", () => {
  assert.equal(printSizeVerdict("x".repeat(1000)), "");
  assert.match(printSizeVerdict("x".repeat(PRINT_MAX_HTML_CHARS + 1)), /too large to print/);
});

test("Fix 164: report print goes through the guard; the program reports the computer load", () => {
  const exp = read("src/lib/report-export.ts");
  assert.match(exp, /printSizeVerdict\(html\)/);
  assert.match(exp, /heavyJobBlocked\(\)\.then/);
  assert.match(read("desktop/preload.cjs"), /resourceStatus: \(\) => invoke\("sjmr-resource-status"/);
  const main = read("desktop/electron-main.cjs");
  assert.match(main, /ipcMain\.handle\("sjmr-resource-status"/);
  assert.match(main, /os\.freemem\(\)/);
});
