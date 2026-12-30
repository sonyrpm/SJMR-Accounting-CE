import assert from "node:assert/strict";
import test from "node:test";
import { cancelledTxGate, markTxCancelled, resetCancelledTx } from "./books-server.mjs";

const WRITE = "insert into invoices (id) values ('late')";

test("every session whose save was cancelled stays refused, not only the last one (the reported bug)", () => {
  resetCancelledTx();
  markTxCancelled("A", 1000);
  markTxCancelled("B", 2000);
  assert.equal(cancelledTxGate("A", WRITE, 2500).ok, false, "A's late write is refused");
  assert.equal(cancelledTxGate("B", WRITE, 2500).ok, false, "B's late write is refused");
  assert.match(cancelledTxGate("A", WRITE, 2500).error, /timed out and was cancelled/);
  assert.equal(cancelledTxGate("C", WRITE, 2500).ok, true, "a session that was never cancelled is untouched");
});

test("a rollback or a new begin lets the session work again, and only that session", () => {
  resetCancelledTx();
  markTxCancelled("A", 1000);
  markTxCancelled("B", 1000);
  assert.equal(cancelledTxGate("A", "rollback", 1500).ok, true);
  assert.equal(cancelledTxGate("A", WRITE, 1600).ok, true, "A is clear after its rollback");
  assert.equal(cancelledTxGate("B", WRITE, 1600).ok, false, "B is still refused");
  assert.equal(cancelledTxGate("B", "begin", 1700).ok, true);
  assert.equal(cancelledTxGate("B", WRITE, 1800).ok, true);
});

test("a commit from a cancelled session is refused (it must not make a half save permanent)", () => {
  resetCancelledTx();
  markTxCancelled("A", 1000);
  assert.equal(cancelledTxGate("A", "commit", 1100).ok, false);
});

test("a cancelled mark expires after ten minutes so an old one cannot block a session for ever", () => {
  resetCancelledTx();
  markTxCancelled("A", 1000);
  assert.equal(cancelledTxGate("A", WRITE, 1000 + 10 * 60 * 1000 + 1).ok, true);
});

test("wiring: the 30 second release marks the session and every statement passes the gate", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  assert.match(src, /if \(held\) markTxCancelled\(held\)/);
  assert.match(src, /const gate = cancelledTxGate\(sid, text\)/);
  assert.doesNotMatch(src, /cancelledTxSession/);
});
