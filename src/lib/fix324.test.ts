import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sendQuestion } from "./einvoice-provider.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("Fix 324: a failed settings save is reported and never resets the invoice design", () => {
  const src = read("./server/masters.ts");
  const at = src.indexOf("Fix 325: the requested settings");
  assert.ok(at > 0);
  const block = src.slice(at, at + 1200);
  assert.match(block, /await withTx\(sql, async \(\) => \{/);
  assert.doesNotMatch(block, /designKeys|sent\.map|oldColumn/, "no subset-only retry");
  assert.doesNotMatch(block, /\|\| "tally"/, "no default design written by the fallback");
  assert.doesNotMatch(src, /data\.invoice_design \|\| "tally"/);
});

test("Fix 324: delivery-note print data needs the delivery-note right", () => {
  const src = read("./server/sales.ts");
  const at = src.indexOf('if (kind === "delivery-note") {');
  assert.match(src.slice(at, at + 200), /requireModule\(sql, context\.userId, "deliveryNotes", "view"\)/);
});

test("Fix 324: the Sandbox question no longer promises 'not locked' (Fix 278 locks approved Sandbox documents)", () => {
  const q = sendQuestion("Aigentrix", "SANDBOX", "invoice", false);
  assert.doesNotMatch(q, /not locked/);
  assert.match(q, /locked if 'Lock the document automatically' is on/);
});
