// Phase 5 (Plan v3 4.2, 8.3, 10): storage descriptor, open plan and request gates without a native server.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as SD from "./storage-descriptor.mjs";
import { createEngine } from "./books-engine-interface.mjs";
import { booksRequestGate, openBooksEngine } from "./books-server.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sd-test-"));

test("no descriptor = legacy PGlite company, nothing changes", () => {
  const dir = tmp();
  const plan = SD.openPlan(path.join(dir, "pgdata"));
  assert.equal(plan.engine, "pglite");
  assert.equal(plan.descriptor, null);
  assert.equal(fs.existsSync(path.join(dir, "storage.json")), false);
});

test("descriptor is written atomically and read back normalised", () => {
  const dir = tmp();
  SD.writeDescriptor(dir, { companyId: "c1", engine: "native", state: "native-unwritten", native: { database: "sjmr_c_c1", clusterId: "42" }, migrationGeneration: 2, minClientVersion: "5.0.0" });
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.includes(".tmp")), []);
  const d = SD.readDescriptor(dir);
  assert.equal(d.engine, "native");
  assert.equal(d.native.database, "sjmr_c_c1");
  assert.equal(d.migrationGeneration, 2);
  assert.equal(d.firstNativeWriteAt, null);
});

test("native company: refused with the flag OFF, opened with it ON; moving states never open", () => {
  const dir = tmp();
  const pgdata = path.join(dir, "pgdata");
  SD.writeDescriptor(dir, { engine: "native", state: "native-live", native: { database: "sjmr_c_x" }, migrationGeneration: 1 });
  assert.throws(() => SD.openPlan(pgdata), (e) => e.code === "NATIVE_NOT_ENABLED");
  assert.equal(SD.openPlan(pgdata, { nativeEnabled: true }).engine, "native");
  for (const state of ["frozen", "migrating", "reversing", "publishing"]) {
    SD.writeDescriptor(dir, { engine: "native", state, native: { database: "sjmr_c_x" } });
    assert.throws(() => SD.openPlan(pgdata, { nativeEnabled: true }), (e) => e.code === "BOOKS_MOVING", state);
  }
  SD.writeDescriptor(dir, { engine: "pglite", state: "frozen" });
  assert.throws(() => SD.openPlan(pgdata), (e) => e.code === "BOOKS_MOVING");
  SD.writeDescriptor(dir, { engine: "native", state: "native-live" });
  assert.throws(() => SD.openPlan(pgdata, { nativeEnabled: true }), /does not name its database/);
});

test("damaged or unknown descriptor is an error, never a silent PGlite open", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "storage.json"), "{ not json");
  assert.throws(() => SD.openPlan(path.join(dir, "pgdata")), /damaged/);
  fs.writeFileSync(path.join(dir, "storage.json"), JSON.stringify({ engine: "sqlite" }));
  assert.throws(() => SD.openPlan(path.join(dir, "pgdata")), /unknown database engine/);
});

test("client versions compare numerically", () => {
  assert.equal(SD.compareVersions("5.0.0", "5.0.0"), 0);
  assert.equal(SD.compareVersions("5.10.0", "5.9.9"), 1);
  assert.equal(SD.compareVersions("4.9", "5.0.0"), -1);
});

test("native flag is OFF by default and the interface refuses native then", () => {
  const before = process.env.SJMR_NATIVE_ENGINE;
  delete process.env.SJMR_NATIVE_ENGINE;
  assert.equal(SD.nativeFlagOn({}), false);
  assert.equal(SD.nativeFlagOn({ nativeEngine: true }), true);
  assert.throws(() => createEngine({}, { backend: "native" }), (e) => e.code === "ENGINE_BACKEND_UNAVAILABLE");
  if (before !== undefined) process.env.SJMR_NATIVE_ENGINE = before;
});

test("PGlite books (no descriptor): request gates change nothing", () => {
  assert.equal(openBooksEngine().engine, "pglite");
  assert.equal(booksRequestGate({ headers: {} }, { write: true }), null);
  assert.equal(booksRequestGate({ headers: { "x-sjmr-books-generation": "7" } }, { write: false }), null);
});

test("migration log is append-only JSON lines", () => {
  const dir = tmp();
  SD.logMigrationEvent(dir, { event: "a" });
  SD.logMigrationEvent(dir, { event: "b" });
  const lines = fs.readFileSync(path.join(dir, "migration-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.event), ["a", "b"]);
});
