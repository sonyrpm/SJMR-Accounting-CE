// PSQL Phase 2b (Plan v3 section 7): the window side of idempotent saves. One request id per press of Save, resent unchanged when the
// answer was lost (idempotent-android-retry, client half); a double click while the same save runs gets the first answer
// (idempotent-save-double-click, client half). The main PC half is desktop/save-requests.test.mjs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { coalesceSave, newSaveRequestId, saveKey, stableSaveJson } from "./save-dedupe.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../..");

test("idempotent-android-retry (client): a lost answer is resent with the same request id; reads and id-less calls are not resent", async () => {
  const realFetch = globalThis.fetch;
  const hadWindow = "window" in globalThis;
  (globalThis as { window?: unknown }).window = { sessionStorage: { getItem: () => null } };
  const client = await import("./server-fn-client.ts");
  client.setServerBooksCheck(async () => true);
  client.setSaveRetryDelays([1, 1]);
  const sent: Record<string, unknown>[] = [];
  let drops = 0, badAnswers = 0;
  const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;
  globalThis.fetch = (async (url: string, init?: { body?: string }) => {
    if (String(url).includes("fn-status")) return answer(200, { mode: "all", names: ["sales.saveInvoice", "masters.saveCustomer", "t.read"] });
    sent.push(JSON.parse(init?.body || "{}"));
    if (drops > 0) {
      drops -= 1;
      throw new Error("network dropped (Android reconnect)");
    }
    if (badAnswers > 0) {
      badAnswers -= 1;
      return new Response("{interrupted", { status: 200 });
    }
    return answer(200, { ok: true, value: { id: "doc-1" } });
  }) as never;
  try {
    client.forgetFnStatus();
    const id = newSaveRequestId();
    assert.match(id, /^[A-Za-z0-9-]{16,100}$/);
    assert.notEqual(newSaveRequestId(), id);
    drops = 2;
    assert.deepEqual(await client.callOnMainPc("sales.saveInvoice", "POST", { a: 1 }, "u1", id), { handled: true, value: { id: "doc-1" } });
    assert.equal(sent.length, 3, "two resends after two lost answers");
    assert.deepEqual(new Set(sent.map((b) => b.requestId)), new Set([id]), "every resend carries the same request id");
    sent.length = 0;
    badAnswers = 2;
    assert.deepEqual(await client.callOnMainPc("sales.saveInvoice", "POST", { a: 1 }, "u1", id), { handled: true, value: { id: "doc-1" } });
    assert.equal(sent.length, 3, "a lost response body also reuses the transactional save id");
    assert.deepEqual(new Set(sent.map(b => b.requestId)), new Set([id]));
    sent.length = 0;
    badAnswers = 1;
    await assert.rejects(() => client.callOnMainPc("masters.saveCustomer", "POST", { name: "Test" }, "u1", id), /answer to this change was lost/);
    assert.equal(sent.length, 1, "a non-transactional response-body loss is not resent");
    sent.length = 0;
    drops = 3;
    await assert.rejects(() => client.callOnMainPc("sales.saveInvoice", "POST", { a: 1 }, "u1", id), /Could not reach the books on the main PC/);
    assert.equal(sent.length, 3, "gives up after the retry limit with the usual message");
    sent.length = 0;
    drops = 1;
    client.setReadRetryDelays([1, 1]);
    // Fix 292: a read changes nothing, so a lost answer is simply asked again (twice at most)
    assert.deepEqual(await client.callOnMainPc("t.read", "GET", null, "u1", id), { handled: true, value: { id: "doc-1" } });
    assert.equal(sent.length, 2, "a read is asked again after a lost answer");
    assert.equal(sent[0].requestId, undefined, "a read carries no request id");
    sent.length = 0;
    drops = 5;
    await assert.rejects(() => client.callOnMainPc("t.read", "GET", null, "u1", id), /Could not reach/);
    assert.equal(sent.length, 3, "a read gives up after two more tries");
    sent.length = 0;
    drops = 1;
    await assert.rejects(() => client.callOnMainPc("sales.saveInvoice", "POST", { a: 1 }, "u1"), /Could not reach/);
    assert.equal(sent.length, 1, "a save without a request id is never resent (old behaviour)");
    assert.equal("requestId" in sent[0], false);
  } finally {
    globalThis.fetch = realFetch;
    client.setSaveRetryDelays(null);
    client.setReadRetryDelays(null);
    client.setServerBooksCheck(null);
    client.forgetFnStatus();
    if (!hadWindow) delete (globalThis as { window?: unknown }).window;
  }
});

test("idempotent-save-double-click (client): the same save clicked twice while running starts once; after it ends a new save starts", async () => {
  let starts = 0;
  let finish: (v: string) => void = () => {};
  const start = () => {
    starts += 1;
    return new Promise<string>((resolve) => {
      finish = resolve;
    });
  };
  const key = saveKey("ledger.saveJournal", "u1", { b: [1, { y: 2, x: 1 }], a: "x" });
  assert.equal(key, saveKey("ledger.saveJournal", "u1", { a: "x", b: [1, { x: 1, y: 2 }] }), "key ignores property order");
  assert.notEqual(key, saveKey("ledger.saveJournal", "u2", { a: "x", b: [1, { x: 1, y: 2 }] }), "another user is another save");
  assert.notEqual(key, saveKey("ledger.saveJournal", "u1", { a: "y", b: [1, { x: 1, y: 2 }] }), "other input is another save");
  const first = coalesceSave(key, start);
  const second = coalesceSave(key, start);
  assert.equal(first, second);
  assert.equal(starts, 1);
  finish("JV-0001");
  assert.equal(await second, "JV-0001");
  const third = coalesceSave(key, start);
  assert.equal(starts, 2, "a finished save is never merged with a later one");
  finish("JV-0002");
  assert.equal(await third, "JV-0002");
  assert.equal(stableSaveJson(undefined), "null");
});

test("the window wiring: one id per press of Save, reused by the filed-period retry; nested saves are never merged", () => {
  const localFn = readFileSync(join(ROOT, "src/lib/local-fn.ts"), "utf8");
  assert.match(localFn, /const requestId = info\.method === "POST" \? newSaveRequestId\(\) : undefined;/);
  assert.match(localFn, /callOnMainPc\(info\.name, info\.method, data, userId, requestId\)/);
  assert.match(localFn, /saveQueue\.isNestedNext\(\)\) return runLocalFn/);
  assert.match(localFn, /coalesceSave\(key, \(\) => runLocalFn\(info, input, exec\)\)/);
  const server = readFileSync(join(ROOT, "desktop/books-server.mjs"), "utf8");
  assert.match(server, /requestId: body\.requestId/);
});
