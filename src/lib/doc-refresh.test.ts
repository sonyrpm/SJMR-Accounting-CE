import assert from "node:assert/strict";
import test from "node:test";
import {
  DOC_CHANGED_ELSEWHERE,
  SAVED_REFRESH_FAILED,
  docSavedEvent,
  draftKeepsLocalEdit,
  editorReady,
  reduceFetchGate,
  responseIsCurrent,
  saveNotice,
  shouldAdoptCommitted,
} from "./doc-refresh.ts";
import { withTx } from "./app-db.ts";

test("a cached success does not open the editor until a fetch for this visit finishes", () => {
  let gate = { started: false, settled: false };
  gate = reduceFetchGate(gate, { fetching: false, success: true });
  assert.equal(editorReady(gate, true), false);
  gate = reduceFetchGate(gate, { fetching: true, success: true });
  assert.equal(editorReady(gate, true), false);
  gate = reduceFetchGate(gate, { fetching: false, success: true });
  assert.equal(editorReady(gate, true), true);
  gate = reduceFetchGate(gate, { fetching: true, success: true });
  assert.equal(editorReady(gate, true), true);
});

test("a failed fetch does not open the editor", () => {
  let gate = reduceFetchGate({ started: false, settled: false }, { fetching: true, success: false });
  gate = reduceFetchGate(gate, { fetching: false, success: false });
  assert.equal(editorReady(gate, false), false);
});

test("a clean editor adopts a newer snapshot and a dirty editor does not", () => {
  assert.equal(shouldAdoptCommitted({ clean: true, documentId: "a", previousToken: "", nextToken: "1" }), "keep");
  assert.equal(shouldAdoptCommitted({ clean: true, documentId: "a", previousToken: "1", nextToken: "2" }), "adopt");
  assert.equal(shouldAdoptCommitted({ clean: false, documentId: "a", previousToken: "1", nextToken: "2" }), "conflict");
  assert.equal(shouldAdoptCommitted({ clean: true, documentId: "", previousToken: "1", nextToken: "2" }), "keep");
  assert.equal(DOC_CHANGED_ELSEWHERE.includes("unsaved edits"), true);
});

test("an older detail response does not replace a newer one", () => {
  assert.equal(responseIsCurrent(2, 3), false);
  assert.equal(responseIsCurrent(3, 3), true);
  assert.equal(draftKeepsLocalEdit({ baseline: "a", current: "b", saving: false }), true);
  assert.equal(draftKeepsLocalEdit({ baseline: "a", current: "b", saving: true }), false);
  assert.equal(draftKeepsLocalEdit({ baseline: "", current: "b", saving: false }), false);
});

test("a saved document whose refresh failed is not described as unsaved", () => {
  assert.equal(saveNotice("Invoice 12 saved", false), "Invoice 12 saved");
  assert.equal(saveNotice("Invoice 12 saved", true), SAVED_REFRESH_FAILED);
  assert.equal(SAVED_REFRESH_FAILED.includes("unsaved"), false);
});

test("a document event carries identity only", () => {
  const event = docSavedEvent({ company: "Example Water", kind: "invoice", id: "inv-1" });
  assert.deepEqual(event, { company: "Example Water", kind: "invoice", id: "inv-1" });
  assert.equal(JSON.stringify(event).includes("notes"), false);
});

test("the outer transaction resolves only after commit", async () => {
  const log: string[] = [];
  const sql = {
    query: async (text: string) => {
      log.push(String(text).split(/\s+/)[0] || "");
      return [];
    },
  };
  let during = "";
  const result = await withTx(sql as never, async () => {
    during = log.join(",");
    return "saved";
  });
  assert.equal(result, "saved");
  assert.equal(during.includes("commit"), false);
  assert.deepEqual(log, ["begin", "commit"]);
});
