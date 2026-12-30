// Fix 929: a start number for each document series.
import assert from "node:assert/strict";
import test from "node:test";
import { chooseNextSequence, parseDocStarts, startNumberFor, startNumberProblem, withStartNumber } from "./doc-sequence.ts";

const next = (saved: string[], start: number, more = {}) => chooseNextSequence({ prefix: "INV-", saved: saved.map((no) => ({ no })), counter: 8, width: "auto", legacyWidth: 4, start, ...more }).formatted;

test("the start number counts only while it is higher than what is saved", () => {
  assert.equal(next([], 0), "INV-0008", "none set: the counter, as before");
  assert.equal(next([], 501), "INV-0501");
  assert.equal(next([], 3), "INV-0003", "nothing is saved with this prefix, so a lower start than the counter is fine");
  assert.equal(next(["INV-12"], 501), "INV-501", "the digits follow the last saved number");
  assert.equal(next(["INV-501"], 501), "INV-502");
  assert.equal(next(["INV-900"], 501), "INV-901");
  assert.equal(next(["OTHER-900"], 501), "INV-0501");
  assert.equal(next([], 0, { mode: "YEARLY" }), "INV-0001");
  assert.equal(next([], 20, { mode: "YEARLY" }), "INV-0020");
  assert.equal(next([], 20, { atLeast: 25 }), "INV-0025", "another PC took the first ones");
});

test("each printed prefix has its own; empty takes it out; damaged text is never used", () => {
  const a = withStartNumber("", "invoice", "INV/2026/", "501"), b = withStartNumber(a, "invoice", "INV/2027/", "7");
  assert.equal(startNumberFor(b, "invoice", "INV/2026/"), 501);
  assert.equal(startNumberFor(b, "invoice", "INV/2027/"), 7);
  assert.equal(startNumberFor(b, "receipt", "INV/2026/"), 0);
  assert.equal(startNumberFor(withStartNumber(b, "invoice", "INV/2026/", " "), "invoice", "INV/2026/"), 0);
  for (const bad of [null, "", "x", "[]", "5", '{"a":1}', '{"[1,2]":3}', '{"[\\"invoice\\",\\"A\\"]":"9"}']) assert.deepEqual(parseDocStarts(bad), {}, String(bad));
});

test("a used number or a wrong text is named", () => {
  assert.equal(startNumberProblem("", 5, "INV-5"), "");
  assert.equal(startNumberProblem("6", 5, "INV-5"), "");
  assert.match(startNumberProblem("5", 5, "INV-5"), /INV-5 is already used, so the start number must be 6 or higher/);
  for (const bad of ["0", "-1", "1.5", "abc", "1e3", "1000000000"]) assert.match(startNumberProblem(bad, 0, ""), /whole number from 1/);
});
