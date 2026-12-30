// Backup speed: the main PC gives each books request its own connection object; the schema must be prepared once per open books
// (its scope), not once per backup. Since Fix 222 every one of those statements is a flushed commit.
import assert from "node:assert/strict";
import test from "node:test";
import { ensureFeatureTables, schemaKey } from "./feature-schema.mjs";
import { makeRequestSql } from "./server-fns-host.mjs";

function countingQuery() {
  const seen = { n: 0 };
  const query = async (text) => {
    if (!/^\s*select\b/i.test(String(text))) seen.n += 1;
    return [];
  };
  return { seen, query };
}

test("request connections of one open books share the prepared schema; a new scope prepares it again", async () => {
  const { seen, query } = countingQuery();
  const scope = {};
  await ensureFeatureTables(makeRequestSql({ session: "a", scope, query }));
  const first = seen.n;
  assert.ok(first > 20, "the first request prepares the schema");
  await ensureFeatureTables(makeRequestSql({ session: "b", scope, query }));
  await ensureFeatureTables(makeRequestSql({ session: "c", scope, query }));
  assert.equal(seen.n, first, "later backups on the same books run no schema statements");
  await ensureFeatureTables(makeRequestSql({ session: "d", scope: {}, query }));
  assert.equal(seen.n, first * 2, "after a company switch or restore (new scope) the schema is prepared again");
});

test("a plain connection without a scope is its own key", () => {
  const sql = { query: async () => [] };
  assert.equal(schemaKey(sql), sql);
  const scope = {};
  assert.equal(schemaKey(makeRequestSql({ session: "x", scope, query: async () => [] })), scope);
});

test("a failed preparation is retried by the next request of the same books", async () => {
  const scope = {};
  let fail = true;
  const query = async () => { if (fail) throw new Error("disk"); return []; };
  await assert.rejects(ensureFeatureTables(makeRequestSql({ session: "f1", scope, query })));
  fail = false;
  await ensureFeatureTables(makeRequestSql({ session: "f2", scope, query }));
});
