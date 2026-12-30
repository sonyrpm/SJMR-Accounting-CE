// Kit 8k finding (2026-11-04, real PostgreSQL 16, database restarted under a running engine): the first save after the restart found the service
// still starting, the reconnect failed (NATIVE_UNAVAILABLE), and EVERY later save then waited forever: reconnect() had already cleared the
// 'connection broken' mark and left a client that never connected, and a pg client queues a query on an unconnected client without end.
// A failed reconnect must keep the mark so the next statement tries again.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createNativeBooksEngine } from "./books-native-engine.mjs";

function fakeServer() {
  const log = { clients: 0, connectFails: 0 };
  const clients = [];
  let up = true, cluster = "1", durable = true;
  log.writes = 0;
  const factory = () => {
    const n = ++log.clients;
    const c = new EventEmitter();
    c.processID = 100 + n;
    clients.push(c);
    c.connected = false;
    c.connect = async () => { if (!up) { log.connectFails++; throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }); } c.connected = true; };
    c.end = async () => {};
    // like pg: a query on a client that never connected is queued and never answered
    c.query = (text) => {
      if (!c.connected) return new Promise(() => {});
      if (/pg_control_system/.test(text)) return Promise.resolve({ command: "SELECT", rows: [{ cluster, db: "books_x", role: "r", v: "180006" }], fields: [] });
      if (/current_setting\('fsync'\)/.test(text)) return Promise.resolve({command:"SELECT",rows:[{f:durable?"on":"off",s:"on",p:"on"}]});
      if (/^insert/i.test(text)) log.writes++;
      return Promise.resolve({ command: /^\s*begin/i.test(text) ? "BEGIN" : /^\s*commit/i.test(text) ? "COMMIT" : "SELECT", rows: [{ one: 1 }], fields: [] });
    };
    return c;
  };
  return { factory, log, clients, setUp: (v) => { up = v; }, setCluster: v => { cluster=v; }, setDurable: v => { durable=v; } };
}
const within = (p, ms) => Promise.race([p.then(() => "ok", (e) => "err:" + (e && e.code)), new Promise((r) => setTimeout(() => r("HANG"), ms))]);

test("a reconnect that fails while the service is still starting does not leave every later statement waiting forever", async () => {
  const s = fakeServer();
  const e = createNativeBooksEngine({ connection: {}, database: "books_x", poolSize: 1, clientFactory: s.factory });
  await e.waitReady;
  assert.equal(await within(e.query("select 1"), 1000), "ok");
  // the service goes away: the connected client reports the lost socket while idle, and the first reconnect finds the service not back yet
  s.setUp(false);
  s.clients[0].emit("error", new Error("Connection terminated unexpectedly"));
  assert.equal(await within(e.query("select 1"), 1500), "err:NATIVE_UNAVAILABLE", "the first statement says the service is not reachable");
  // still down: the next statement must say so again (old code: it waited forever on the client that never connected)
  assert.equal(await within(e.query("select 1"), 1500), "err:NATIVE_UNAVAILABLE", "a second statement while the service is still down is answered, not queued forever");
  // the service is back: the next statement reconnects and works, and so does a whole save
  s.setUp(true);
  assert.equal(await within(e.query("select 1"), 1500), "ok", "the first statement after the service is back works");
  assert.equal(await within(e.transaction(async (t) => { await t.query("select 1"); }), 1500), "ok", "a normal save works again");
  assert.ok(s.log.connectFails >= 2, "the reconnect was really tried while the service was down");
  await e.close();
});


test("reconnect refuses another cluster before any write, then recovers on the original cluster", async () => {
  const s=fakeServer(), e=createNativeBooksEngine({connection:{},database:"books_x",clusterId:"1",poolSize:1,clientFactory:s.factory});
  try {
    await e.waitReady;
    s.setCluster("2");s.clients[0].emit("error",new Error("Connection terminated unexpectedly"));
    await assert.rejects(()=>e.query("insert into fixture values(1)"),error=>error.code==="NATIVE_CLUSTER_MISMATCH");
    assert.equal(s.log.writes,0);assert.equal(e.identity().clusterId,"1");
    s.setCluster("1");await e.query("select 1");assert.equal(e.identity().clusterId,"1");
  } finally { await e.close(); }
});

test("reconnect refuses unsafe durability before any write", async () => {
  const s=fakeServer(), e=createNativeBooksEngine({connection:{},database:"books_x",clusterId:"1",poolSize:1,clientFactory:s.factory});
  try {
    await e.waitReady;s.setDurable(false);s.clients[0].emit("error",new Error("Connection terminated unexpectedly"));
    await assert.rejects(()=>e.query("insert into fixture values(1)"),error=>error.code==="NATIVE_DURABILITY");
    assert.equal(s.log.writes,0);s.setDurable(true);await e.query("select 1");
  } finally { await e.close(); }
});
