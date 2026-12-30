import assert from "node:assert/strict";
import test from "node:test";
import { childCodeAllowed, nextChildCode, parentCycle, parentRejection } from "./fixed-asset-tree.ts";

test("two vehicles under cars receive different child codes", () => {
  const first = nextChildCode("4001", []);
  const second = nextChildCode("4001", [first]);
  assert.equal(first, "4001-001");
  assert.equal(second, "4001-002");
  assert.equal(childCodeAllowed("4001", first, [second]), true);
  assert.equal(childCodeAllowed("4001", first, [first]), false);
  assert.equal(childCodeAllowed("4002", first, []), false);
  assert.equal(nextChildCode("4001", ["4001"]), "4001-001");
});

test("accumulated depreciation and a child account cannot be parents", () => {
  assert.match(parentRejection({ id: "a", code: "4004", kind: "accum-dep", active: true, parentId: "" }), /Accumulated depreciation/);
  assert.match(parentRejection({ id: "a", code: "4001-001", kind: "fixed-asset", active: true, parentId: "cars" }), /top-level/);
  assert.match(parentRejection({ id: "a", code: "4001", kind: "fixed-asset", active: false, parentId: "" }), /inactive/);
  assert.equal(parentRejection({ id: "cars", code: "4001", kind: "fixed-asset", active: true, parentId: "" }), "");
});

test("child codes do not fill an interior gap", () => {
  assert.equal(nextChildCode("4001", ["4001-001", "4001-003"]), "4001-004");
  assert.equal(nextChildCode("4001", ["4001-001"]), "4001-002");
  assert.equal(nextChildCode("4001", ["4001-003", "4002-001"]), "4001-004");
});

test("a parent link cannot cycle", () => {
  const parents = new Map<string, string>([["b", "a"], ["a", ""]]);
  assert.equal(parentCycle("a", "b", parents), true);
  assert.equal(parentCycle("c", "a", parents), false);
});
