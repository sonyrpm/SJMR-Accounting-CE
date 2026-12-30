// Pre-merge review finding 1 (2026-11-04): a COMMIT that the database turned into a ROLLBACK must never be reported as a stored save.
// Reproduced on the real PGlite and on PostgreSQL 16: begin, insert, a caught SQL error, commit -> no error, 0 rows stored.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { commitRolledBack, isCommitText, createEngine, enginePaths } from "./books-engine-interface.mjs";
import { createNativeBooksEngine } from "./books-native-engine.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));

test("a plain COMMIT is recognised; a rolled-back answer is detected only for it", () => {
  for (const t of ["commit", "COMMIT;", " end ", "commit work", "commit transaction;", "commit and chain"]) assert.equal(isCommitText(t), true, t);
  for (const t of ["rollback", "commit prepared 'x'", "select 'commit'", "insert into t values (1); commit", "begin"]) assert.equal(isCommitText(t), false, t);
  assert.equal(commitRolledBack("commit", { command: "ROLLBACK" }), true);
  assert.equal(commitRolledBack("commit", [{ command: "ROLLBACK" }]), true);
  assert.equal(commitRolledBack("commit", { command: "COMMIT" }), false);
  assert.equal(commitRolledBack("rollback", { command: "ROLLBACK" }), false, "an explicit rollback is not an error");
  assert.equal(commitRolledBack("commit", undefined), false);
});

for (const inThread of [true, false]) {
  test(`real PGlite (${inThread ? "in this process" : "worker thread"}): a commit after a caught SQL error is refused and nothing is stored; a normal save still commits`, async () => {
    const db = createEngine({ ...enginePaths(REPO), memory: true }, { inThread });
    try {
      await db.waitReady;
      await db.exec("create table t1(a int)");
      await db.exec("begin");
      await db.query("insert into t1 values (1)");
      await assert.rejects(db.query("select 1/0"), /division by zero/);
      await assert.rejects(db.query("commit"), (e) => e.code === "COMMIT_ROLLED_BACK" && /not stored/.test(e.message));
      assert.equal((await db.query("select count(*)::int c from t1")).rows[0].c, 0, "the insert was rolled back");
      await db.exec("begin");
      await db.query("insert into t1 values (2)");
      await db.query("commit");
      assert.equal((await db.query("select count(*)::int c from t1")).rows[0].c, 1, "a normal save is stored");
      // the engine's own transaction() helper reports it too
      if (!inThread) {
        await assert.rejects(db.transaction(async (tx) => { await tx.query("insert into t1 values (3)"); try { await tx.query("select 1/0"); } catch { /* caught on purpose */ } }), (e) => e.code === "COMMIT_ROLLED_BACK");
        assert.equal((await db.query("select count(*)::int c from t1")).rows[0].c, 1);
      }
    } finally { await db.close(); }
  });
}

function fakeNative({ commit }) {
  const factory = () => {
    const c = new EventEmitter();
    c.processID = 7;
    c.connect = async () => {};
    c.end = async () => {};
    c.query = async (text) => {
      if (/pg_control_system/.test(text)) return { command: "SELECT", rows: [{ cluster: "1", db: "books_x", role: "r", v: "180006" }], fields: [] };
      if (/^\s*commit\s*;?\s*$/i.test(text)) return commit();
      return { command: /^\s*begin/i.test(text) ? "BEGIN" : "SELECT", rows: [], fields: [] };
    };
    return c;
  };
  return createNativeBooksEngine({ connection: {}, database: "books_x", poolSize: 1, clientFactory: factory });
}

test("native engine: a COMMIT answered ROLLBACK is refused (plain query and transaction helper); a real COMMIT passes", async () => {
  const bad = fakeNative({ commit: async () => ({ command: "ROLLBACK", rows: [], fields: [] }) });
  await bad.waitReady;
  await bad.exec("begin");
  await assert.rejects(bad.query("commit"), (e) => e.code === "COMMIT_ROLLED_BACK");
  await assert.rejects(bad.transaction(async () => 1), (e) => e.code === "COMMIT_ROLLED_BACK");
  await bad.close();
  const good = fakeNative({ commit: async () => ({ command: "COMMIT", rows: [], fields: [] }) });
  await good.waitReady;
  assert.equal(await good.transaction(async () => "stored"), "stored");
  assert.equal((await good.query("select 1")).command, "SELECT", "the command tag travels with the result");
  await good.close();
});

test("native engine: a connection lost while the COMMIT was in flight is an UNCERTAIN save, not 'nothing was saved'", async () => {
  const lost = fakeNative({ commit: async () => { throw Object.assign(new Error("Connection terminated unexpectedly"), { code: "57P01" }); } });
  await lost.waitReady;
  await lost.exec("begin");
  await assert.rejects(lost.query("commit"), (e) => e.code === "COMMIT_UNCERTAIN" && /may or may not be saved/.test(e.message) && !/Nothing was saved/.test(e.message));
  await lost.close();
});

test("wiring: the books server releases the books lock when the engine refuses a rolled-back COMMIT", () => {
  const s = fs.readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  const at = s.indexOf('err.code === "COMMIT_ROLLED_BACK"');
  assert.ok(at > 0, "the session path knows the code");
  const block = s.slice(at - 80, at + 320);
  assert.match(block, /kind === "end"[\s\S]*pgInTx = false;[\s\S]*txSession = null;/);
});
