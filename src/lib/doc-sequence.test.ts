import assert from "node:assert/strict";
import test from "node:test";
import { chooseNextSequence, formatDocSequence, suffixOf } from "./doc-sequence.ts";

const invoices = [
  { no: "2026/83", savedAt: "2026-09-23T00:00:00Z", id: "a" },
  { no: "2026/0001", savedAt: "2026-09-29T00:00:00Z", id: "b" },
  { no: "2025/999", savedAt: "2025-12-01T00:00:00Z", id: "c" },
  { no: "2026/83A", savedAt: "2026-09-01T00:00:00Z", id: "d" },
];

const receipts = [
  { no: "RV-73", savedAt: "2026-09-27T00:00:00Z", id: "r1" },
  { no: "RV-00002", savedAt: "2026-09-29T00:00:00Z", id: "r2" },
];

test("auto continues the highest numeric suffix and keeps its padding", () => {
  const invoice = chooseNextSequence({ prefix: "2026/", saved: invoices, counter: 1, width: "auto", legacyWidth: 4 });
  assert.equal(invoice.next, 84);
  assert.equal(invoice.formatted, "2026/84");
  assert.equal(invoice.warning, "");
  const receipt = chooseNextSequence({ prefix: "RV-", saved: receipts, counter: 1, width: "auto", legacyWidth: 5 });
  assert.equal(receipt.formatted, "RV-74");
});

test("explicit width applies only to the next number", () => {
  assert.equal(chooseNextSequence({ prefix: "2026/", saved: invoices, counter: 1, width: 4, legacyWidth: 4 }).formatted, "2026/0084");
  assert.equal(chooseNextSequence({ prefix: "RV-", saved: receipts, counter: 1, width: 5, legacyWidth: 5 }).formatted, "RV-00074");
  assert.equal(chooseNextSequence({ prefix: "2026/", saved: invoices, counter: 1, width: 0, legacyWidth: 4 }).formatted, "2026/84");
});

test("width is a minimum, including 9 to 10, 99 to 100 and 100000", () => {
  assert.equal(chooseNextSequence({ prefix: "2026/", saved: [{ no: "2026/9", id: "1" }], counter: 1, width: "auto", legacyWidth: 4 }).formatted, "2026/10");
  assert.equal(chooseNextSequence({ prefix: "RV-", saved: [{ no: "RV-99", id: "1" }], counter: 1, width: 2, legacyWidth: 5 }).formatted, "RV-100");
  assert.equal(formatDocSequence("RV-", 100000, 5), "RV-100000");
  assert.equal(formatDocSequence("2026/", 84, 0), "2026/84");
});

test("a stale counter does not skip ahead of the highest retained number", () => {
  assert.equal(chooseNextSequence({ prefix: "2026/", saved: invoices, counter: 200, width: "auto", legacyWidth: 4 }).formatted, "2026/84");
  const deletedTail = chooseNextSequence({
    prefix: "2026/",
    saved: [{ no: "2026/83", id: "a" }],
    counter: 86,
    width: "auto",
    legacyWidth: 4,
  });
  assert.equal(deletedTail.next, 84);
  assert.equal(deletedTail.formatted, "2026/84");
  const interior = chooseNextSequence({
    prefix: "2026/",
    saved: [{ no: "2026/83", id: "a" }, { no: "2026/85", id: "b" }],
    counter: 86,
    width: "auto",
    legacyWidth: 4,
  });
  assert.equal(interior.formatted, "2026/86");
  const cancelled = chooseNextSequence({
    prefix: "2026/",
    saved: [{ no: "2026/83", id: "a" }, { no: "2026/85", id: "void" }],
    counter: 1,
    width: "auto",
    legacyWidth: 4,
  });
  assert.equal(cancelled.formatted, "2026/86");
});

test("duplicate suffixes use the newest padding and warn", () => {
  const choice = chooseNextSequence({
    prefix: "2026/",
    saved: [
      { no: "2026/0083", savedAt: "2026-01-01T00:00:00Z", id: "old" },
      { no: "2026/83", savedAt: "2026-09-01T00:00:00Z", id: "new" },
    ],
    counter: 1,
    width: "auto",
    legacyWidth: 4,
  });
  assert.equal(choice.formatted, "2026/84");
  assert.match(choice.warning, /2026\/83/);
  assert.match(choice.warning, /not changed/);
});

test("a new company with no matching numbers keeps the legacy width", () => {
  assert.equal(chooseNextSequence({ prefix: "2026/", saved: [], counter: 1, width: "auto", legacyWidth: 4 }).formatted, "2026/0001");
  assert.equal(chooseNextSequence({ prefix: "RV-", saved: [], counter: 1, width: "auto", legacyWidth: 5 }).formatted, "RV-00001");
  assert.equal(chooseNextSequence({ prefix: "PV-", saved: [{ no: "RV-73" }], counter: 3, width: "auto", legacyWidth: 4 }).formatted, "PV-0003");
});

test("an empty prefix uses the counter as its start, and a retry moves forward", () => {
  assert.equal(chooseNextSequence({ prefix: "2027/", saved: invoices, counter: 84, width: 0, legacyWidth: 4 }).formatted, "2027/84");
  const back = chooseNextSequence({ prefix: "2026/", saved: invoices, counter: 100, width: "auto", legacyWidth: 4 });
  assert.equal(back.next, 84);
  assert.equal(back.formatted, "2026/84");
  const retry = chooseNextSequence({ prefix: "2026/", saved: invoices, counter: 1, width: "auto", legacyWidth: 4, atLeast: 85 });
  assert.equal(retry.formatted, "2026/85");
  const otherCompany = chooseNextSequence({ prefix: "2026/", saved: [{ no: "2026/12", id: "other" }], counter: 90, width: "auto", legacyWidth: 4 });
  assert.equal(otherCompany.formatted, "2026/13");
  assert.equal(chooseNextSequence({ prefix: "RV-", saved: invoices, counter: 7, width: "auto", legacyWidth: 5 }).formatted, "RV-00007");
});

test("only a whole prefix plus digits matches", () => {
  assert.equal(suffixOf("2026/", "2026/83")?.n, 83);
  assert.equal(suffixOf("2026/", "2026/0001")?.width, 4);
  assert.equal(suffixOf("RV-", "RV-73")?.n, 73);
  assert.equal(suffixOf("2026/", "2025/83"), null);
  assert.equal(suffixOf("2026/", "2026/83-1"), null);
  assert.equal(suffixOf("2026", "2026/83"), null);
});
