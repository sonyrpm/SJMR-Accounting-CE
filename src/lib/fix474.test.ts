// Fix 474: "RO" (reverse osmosis) is matched as a whole word only when the service code is guessed from a typed line.
import test from "node:test";
import assert from "node:assert/strict";
import { guessServiceCode } from "./service-item.ts";

test("Fix 474: words that only start with 'ro' are not an RO plant", () => {
  assert.equal(guessServiceCode("Roof repair"), "998719");
  assert.equal(guessServiceCode("Room cleaning"), "998719");
  assert.equal(guessServiceCode("Router service"), "998719");
  assert.equal(guessServiceCode("Rotor maintenance"), "998719");
});

test("Fix 474: RO as a word still gives the RO plant code; longer words still match their start", () => {
  assert.equal(guessServiceCode("RO service"), "998717");
  assert.equal(guessServiceCode("ro-plant amc"), "998717");
  assert.equal(guessServiceCode("Ro Machine Maintenance"), "998717");
  assert.equal(guessServiceCode("Water pump repair"), "998717");
  assert.equal(guessServiceCode("RO plant installation"), "998732");
  assert.equal(guessServiceCode("Machines servicing"), "998717", "prefix match kept for longer words");
});
