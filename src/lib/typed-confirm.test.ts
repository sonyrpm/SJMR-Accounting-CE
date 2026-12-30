import test from "node:test";
import assert from "node:assert/strict";
import { typedConfirmMatches, confirmTyped, answerTyped, currentTypedAsk } from "./typed-confirm.ts";

test("typed confirmation: empty never matches; exact (trimmed) when expected is given", () => {
  assert.equal(typedConfirmMatches(""), false);
  assert.equal(typedConfirmMatches("   "), false);
  assert.equal(typedConfirmMatches("Acme"), true);
  assert.equal(typedConfirmMatches(" Acme LLC ", "Acme LLC"), true);
  assert.equal(typedConfirmMatches("acme llc", "Acme LLC"), false);
});

test("typed confirmation: no window = refused; a second ask cancels the first", async () => {
  assert.equal(await confirmTyped({ title: "t", message: "m", label: "l", submit: async () => null }), false);
  const g = globalThis as { window?: unknown };
  g.window = {};
  try {
    const first = confirmTyped({ title: "a", message: "m", label: "l", submit: async () => null });
    const second = confirmTyped({ title: "b", message: "m", label: "l", submit: async () => null });
    assert.equal(await first, false);
    assert.equal(currentTypedAsk()?.title, "b");
    answerTyped(true);
    assert.equal(await second, true);
    assert.equal(currentTypedAsk(), null);
  } finally { delete g.window; }
});
