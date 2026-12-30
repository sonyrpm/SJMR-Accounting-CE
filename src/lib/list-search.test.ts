import assert from "node:assert/strict";
import test from "node:test";
import { likePattern, searchTerms } from "./list-search.ts";

test("purchase-style search keeps each word and escapes like wildcards", () => {
  assert.deepEqual(searchTerms("  SO PURE   1536  "), ["SO", "PURE", "1536"]);
  assert.equal(searchTerms("a b c d e f g h i").length, 8);
  assert.equal(likePattern("100%_off"), "%100\\%\\_off%");
});

test("each search word stays separate so a bill list can require all of them", () => {
  assert.deepEqual(searchTerms("SO PURE 1536 FILTER"), ["SO", "PURE", "1536", "FILTER"]);
  assert.equal(likePattern('20"x4.5'), '%20"x4.5%');
});
