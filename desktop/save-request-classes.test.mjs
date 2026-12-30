// Retry safety is not universal simply because request IDs exist: every writing server action is classified
// by whether its own handler opens a database transaction (then the request row is written INSIDE that transaction, just before COMMIT, so a lost
// answer can never produce a second posting) or not (autocommit statements: the row follows the save, so a lost answer AND a failed row write could
// repeat it). The money paths must be transactional; the rest is a reviewed, pinned list. Adding a writing action that is in neither set fails here
// on purpose: classify it first. Static check of the sources (the lost-answer behaviour itself is proved with real books in save-requests.test.mjs).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const root = new URL("..", import.meta.url).pathname;
const manifest = fs.readFileSync(path.join(root, "desktop/server-fns-manifest.mjs"), "utf8");
const part = manifest.slice(manifest.indexOf("export const WRITE_NAMES"));
const WRITES = part.slice(part.indexOf("["), part.indexOf("]") + 1).match(/"[^"]+"/g).map((s) => s.slice(1, -1));
const dir = path.join(root, "src/lib/server");
const sources = Object.fromEntries(fs.readdirSync(dir).filter((f) => f.endsWith(".ts")).map((f) => [f.replace(/\.ts$/, ""), fs.readFileSync(path.join(dir, f), "utf8")]));
const TX = /withTx\(|withDocSave\(|\.transaction\(|withSaveTx\(|runInTx\(/;

function handlerOf(name) {
  const [mod] = name.split(".");
  const s = sources[mod];
  if (!s) return null;
  const at = s.indexOf(`name: "${name}"`);
  if (at < 0) return null;
  const next = s.indexOf("createServerFn(", at + 10);
  return s.slice(at, next < 0 ? undefined : next);
}

// The actions that post money, documents, stock or journals. Each one must run its writes in one transaction.
const MONEY_PATHS = [
  "sales.saveInvoice", "sales.deleteInvoice", "sales.convertProforma", "sales.saveReceipt", "sales.saveCreditNote",
  "purchases.savePurchase", "purchases.deletePurchase", "purchases.saveVendorPayment", "purchases.saveDebitNote",
  "ledger.saveJournal", "ledger.deleteJournal", "payroll.postPayrollRun", "pdc.markPdcStatus", "pos.savePosSale",
];

test("every money path is transactional: its request row commits together with the posting", () => {
  for (const name of MONEY_PATHS) {
    assert.ok(WRITES.includes(name), `${name} is a writing action`);
    const body = handlerOf(name);
    assert.ok(body, `${name} is declared`);
    assert.match(body, TX, `${name} must write inside a transaction`);
  }
});

test("the host writes the request row inside the transaction, just before COMMIT, and refuses (never repeats) a save whose row says pending or partial", () => {
  const host = fs.readFileSync(path.join(root, "desktop/server-fns-host.mjs"), "utf8");
  assert.match(host, /track\?\.saveRequest && track\.inTx && !track\.saveRequest\.recorded && \/\^\\s\*\(commit\|end\)/);
  assert.match(host, /recordSaveRequest\(session, track\.saveRequest, "pending", null, true\)/);
  assert.match(host, /throw saveRequestError\(row\.state === "partial" \? "save-partial" : "save-already-done"\)/);
  // the one place a repeat is possible: an autocommit action whose row could not be written after it succeeded (logged, never silent)
  assert.match(host, /recordSaveRequest\(session, request, "done", value \?\? null, false\)\.catch\(\(err\) => \{\s+console\.error\("\[save-requests\] request not recorded:"/);
});

test("the autocommit writing actions are a reviewed list (settings, masters, tools); a new writing action must be classified before this test passes", () => {
  const autocommit = WRITES.filter((n) => { const b = handlerOf(n); return !b || !TX.test(b); }).sort();
  const reviewed = JSON.parse(fs.readFileSync(path.join(root, "desktop/save-request-autocommit.json"), "utf8"));
  assert.deepEqual(autocommit, reviewed.actions.slice().sort(), "classify the new or changed writing action, then update desktop/save-request-autocommit.json");
  // none of the money paths is on that list
  for (const n of MONEY_PATHS) assert.ok(!autocommit.includes(n), n);
  assert.ok(reviewed.note.length > 80, "the note says what the list means");
});

// Retry permission is deliberately narrower than all writing actions; adding a money action requires reviewing both sides.
test("automatic retry is restricted to the classified transactional money actions", () => {
  const client = fs.readFileSync(path.join(root, "src/lib/server-fn-client.ts"), "utf8");
  const retry = client.match(/const RETRY_SAFE_WRITES = new Set\(\[([\s\S]*?)\]\)/)[1].match(/"[^"]+"/g).map(s => s.slice(1,-1));
  assert.deepEqual(retry.slice().sort(), MONEY_PATHS.slice().sort());
});
