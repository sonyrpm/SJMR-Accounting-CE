import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isResendable, sendAllowed, type ProviderDocState } from "./einvoice-provider.ts";

const read = (p: string) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");
const st = (status: string, env: "SANDBOX" | "LIVE" = "LIVE"): ProviderDocState => ({ provider: "aigentrix", env, entryId: "", status, taxStatus: "", message: "", at: new Date().toISOString() });

test("which provider statuses may still be overwritten (the provider's own rule)", () => {
  for (const s of ["DRAFT", "VALIDATION_FAILED", "REJECTED", "TRANSMISSION_FAILED"]) assert.equal(isResendable(s), true, s);
  for (const s of ["SUBMITTED", "PROCESSING", "VALIDATION_PASSED", "SENDING", "DELIVERED", "ACKNOWLEDGED"]) assert.equal(isResendable(s), false, s);
  // a document that went through at the provider is not sent again from SJMR (Live)
  assert.equal(sendAllowed(st("ACKNOWLEDGED"), "LIVE").ok, false);
});

test("wiring: a number the provider already holds is taken over, found by number, and shown in the box", () => {
  const actions = read("src/lib/server/ae-einvoice.ts");
  assert.match(actions, /if \(r\.duplicate === true\) \{/);
  assert.match(actions, /action: "EINVOICE_ALREADY_AT_PROVIDER"/);
  assert.doesNotMatch(actions, /if \(env === "LIVE" && !isResendable\(status\)\) await markSentRow\(/, "Fix 278: a number the provider already holds is taken over, locked only by Refresh status");
  assert.match(actions, /providerHost\(\)\("findEntry", \{ documentId: number, ...extra \}\)/);
  // Fix 486: AZDAN is asked by the saved retry key; the number stays on this PC
  assert.match(actions, /findAtProvider\(azdan \? "" : request\.number, \{ xml, key \}\)/);
  assert.match(actions, /const found = await findAtProvider\(await documentNumber\(sql, kind, id\), \{ xml \}\);\n\s+if \(!found\) return \{ ok: false, stage: "provider", error: "The provider entry could not be found\. Check again before sending\.", reasons: \[\] \}/);
  const server = read("desktop/books-server.mjs");
  assert.match(server, /if \(action === "findEntry"\) return einvoiceProvider\.findEntry\(data\?\.documentId, data \|\| \{\}\)/);
  const box = read("src/components/einvoice-provider-box.tsx");
  assert.match(box, /\{refreshOffered\(state\) \? \(/, "the status check is offered whenever a state exists (Fix 486: also while sending)");
  const provider = read("desktop/einvoice-provider.mjs");
  assert.match(provider, /body\.duplicateDocumentId === true/);
  assert.match(provider, /for \(const field of \["parseError", "summary"\]\)/);
});
