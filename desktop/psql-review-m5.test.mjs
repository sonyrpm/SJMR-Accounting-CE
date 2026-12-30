// Review M5: the native books engine reconnects after the database service restarts, and never continues a lost transaction.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createNativeBooksEngine, isConnectionLost } from "./books-native-engine.mjs";

function fakeFactory() {
  const made = [];
  const factory = () => {
    const c = new EventEmitter();
    c.id = made.length; c.log = []; c.dead = false; c.processID = 100 + made.length;
    c.connect = async () => {};
    c.end = async () => {};
    c.query = async (text) => {
      c.log.push(text);
      if (c.dead) throw Object.assign(new Error("Connection terminated unexpectedly"), { code: "57P01" });
      if (/pg_control_system/.test(text)) return { command: "SELECT", rows: [{ cluster: "1", db: "books_x", role: "r", v: "180006" }], fields: [] };
      if (/current_setting\('fsync'\)/.test(text)) return {command:"SELECT",rows:[{f:"on",s:"on",p:"on"}],fields:[]};
      return { command: "SELECT", rows: [{ n: 1 }], fields: [] };
    };
    made.push(c);
    return c;
  };
  return { factory, made };
}
const open = () => {
  const f = fakeFactory();
  const e = createNativeBooksEngine({ connection: {}, database: "books_x", poolSize: 1, clientFactory: f.factory });
  return { e, ...f };
};

test("isConnectionLost recognises a restart but not a SQL error", () => {
  assert.equal(isConnectionLost(Object.assign(new Error("x"), { code: "57P01" })), true);
  assert.equal(isConnectionLost(new Error("Connection terminated unexpectedly")), true);
  assert.equal(isConnectionLost(Object.assign(new Error("dup"), { code: "23505" })), false);
});

test("a statement after the service restarted reconnects instead of failing for ever", async () => {
  const { e, made } = open();
  await e.waitReady;
  assert.equal((await e.query("select 1")).rows[0].n, 1);
  made[0].dead = true;
  made[0].emit("error", new Error("terminating connection"));
  const r = await e.query("select 2");
  assert.equal(r.rows[0].n, 1);
  assert.equal(made.length, 2, "a second connection was made");
  assert.match(made[1].log[0], /TimeZone = 'UTC'/, "session is set up again");
  assert.equal(e.stats.reconnects, 1);
  await e.close();
});

test("a lost connection inside a transaction cancels the save and does not continue on a new connection", async () => {
  const { e, made } = open();
  await e.waitReady;
  await e.query("begin");
  made[0].dead = true;
  await assert.rejects(() => e.query("insert into t values (1)"), (x) => x.code === "TX_LOST");
  assert.equal(made.length, 1, "no new connection was used for the rest of the transaction");
  const r = await e.query("select 3"); // after the failed save the next one starts clean
  assert.equal(r.rows[0].n, 1);
  assert.equal(made.length, 2);
  assert.ok(!made[1].log.some((t) => /insert into/.test(t)));
  await e.close();
});

test("a closed engine stays closed", async () => {
  const { e } = open();
  await e.waitReady;
  await e.close();
  await assert.rejects(() => e.query("select 1"), (x) => x.code === "ENGINE_CLOSED");
});

import { txStateAfter } from "./books-native-engine.mjs";

test("txStateAfter: begin / commit are found in any spelling, in multi-statement text, after comments", () => {
  assert.equal(txStateAfter("begin", false), true);
  assert.equal(txStateAfter("  BEGIN ISOLATION LEVEL SERIALIZABLE", false), true);
  assert.equal(txStateAfter("start transaction read write", false), true);
  assert.equal(txStateAfter("-- open a save\nBEGIN;", false), true);
  assert.equal(txStateAfter("/* x */ begin", false), true);
  assert.equal(txStateAfter("set statement_timeout = 5; begin; insert into t values (1)", false), true, "a begin that is not the first statement");
  assert.equal(txStateAfter("begin; insert into t values (1); commit", false), false, "whole transaction in one text");
  assert.equal(txStateAfter("commit", true), false);
  assert.equal(txStateAfter("insert into t values (1); ROLLBACK;", true), false);
  assert.equal(txStateAfter("end", true), false);
  assert.equal(txStateAfter("abort", true), false);
});

test("txStateAfter: savepoint rollback and prepared transactions do not change the state; plain SQL keeps it", () => {
  assert.equal(txStateAfter("rollback to savepoint a", true), true);
  assert.equal(txStateAfter("rollback to a", true), true);
  assert.equal(txStateAfter("commit prepared 'x'", true), true);
  assert.equal(txStateAfter("select 1", true), true);
  assert.equal(txStateAfter("select 1", false), false);
  assert.equal(txStateAfter("select 'begin'", false), false, "the word inside a value does not open a transaction");
  assert.equal(txStateAfter("with b as (select 1) select * from b", false), false);
  assert.equal(txStateAfter("", true), true);
});

test("a lost connection after a multi-statement begin is a lost transaction, not a silent reconnect", async () => {
  const { e, made } = open();
  await e.waitReady;
  await e.exec("set statement_timeout = 5; begin; insert into t values (1)");
  made[0].dead = true;
  await assert.rejects(() => e.query("select 2"), /connection was lost during a save|TX_LOST|cancelled/i);
});

test("txStateAfter: a ; or the word commit inside a saved value, a quoted name, a dollar-quoted text or a comment is not a statement", () => {
  assert.equal(txStateAfter("insert into t values ('x; commit')", true), true, "commit inside a text value");
  assert.equal(txStateAfter("insert into t values ('it''s; rollback; ok')", true), true, "doubled quote inside a text value");
  assert.equal(txStateAfter("select \"a;commit\" from t", true), true, "quoted name");
  assert.equal(txStateAfter("select $$a; commit; b$$", true), true, "dollar-quoted text");
  assert.equal(txStateAfter("select $q$a; end; b$q$", true), true, "tagged dollar-quoted text");
  assert.equal(txStateAfter("select 1 /* a; commit */", true), true, "comment");
  assert.equal(txStateAfter("insert into t values ('begin; x')", false), false, "begin inside a text value does not open a transaction");
  assert.equal(txStateAfter("insert into t values ('a; b'); commit", true), false, "a real commit after a text value still ends it");
  assert.equal(txStateAfter("select '--'; commit", true), false, "-- inside a text value is not a comment");
});
