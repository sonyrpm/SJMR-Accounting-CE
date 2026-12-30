import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isQuickBooksFigure, quickBooksDocKeys, checkAuditTables } from "./auditor-check.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

test("Fix 166: QuickBooks documents are found by their note, other documents are not", () => {
  const keys = quickBooksDocKeys({
    invoices: [{ id: "i1", notes: "QuickBooks 123" }, { id: "i2", notes: "my note" }, { id: "i3" }],
    purchases: [{ id: "p1", notes: "QuickBooks 9" }],
    credit_notes: [{ id: "c1", notes: "QuickBooks 4" }],
  });
  assert.equal(isQuickBooksFigure({ docType: "invoice", docId: "i1" }, keys), true);
  assert.equal(isQuickBooksFigure({ docType: "invoice", docId: "i2" }, keys), false);
  assert.equal(isQuickBooksFigure({ docType: "invoice", docId: "i3" }, keys), false);
  assert.equal(isQuickBooksFigure({ docType: "purchase", docId: "p1" }, keys), true);
  assert.equal(isQuickBooksFigure({ docType: "purchase", docId: "i1" }, keys), false, "type must match");
  assert.equal(isQuickBooksFigure({ docType: "credit_note", docId: "c1" }, keys), true);
  assert.ok(typeof checkAuditTables === "function");
});

test("Fix 166: wiring — auditor labels QuickBooks figures as warnings; the file check starts early and is used once", () => {
  const a = read("src/lib/server/auditor.ts");
  assert.match(a, /!isQuickBooksFigure\(d, qbDocs\) \? "error" : "warning"/);
  assert.match(a, /QuickBooks rounding \/ own figure/);
  const m = read("desktop/electron-main.cjs");
  assert.match(m, /beginProgramFileCheck\(\);\s*\n\s*const bridge = await startCloudBridge\(\)/);
  assert.match(m, /programFilesEarly = null; \/\/ used once/);
  assert.match(m, /early \? await early\.result : await checkProgramFiles\(\)/);
});
