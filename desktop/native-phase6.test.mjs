// PSQL Phase 6 slice 1: connection files, updater dry run, typed first-save confirmation wiring. No native server needed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as NC from "./native-cluster-config.mjs";
import { nativeConnection, writeDescriptor } from "./storage-descriptor.mjs";
import { planNativeUpdate } from "./native-updater-plan.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "p6-"));
const PW = "x".repeat(32);

test("connection files: written durably, read back, password file private, cluster.json has no secret", () => {
  const root = tmp();
  NC.writeNativeConnection(root, { port: 54318, clusterId: "7412345678901234567" }, PW, { pgVersion: "18.6" });
  const c = NC.readNativeConnection(root);
  assert.deepEqual({ ...c, password: c.password.length }, { host: "127.0.0.1", port: 54318, user: "sjmr_app", clusterId: "7412345678901234567", password: 32 });
  assert.equal(fs.readFileSync(path.join(root, "books", "native", "cluster.json"), "utf8").includes(PW), false);
  assert.deepEqual(fs.readdirSync(path.join(root, "books", "native")).filter((f) => f.includes(".tmp")), []);
  if (process.platform !== "win32") assert.equal(NC.passFileModeOk(root), true);
  const saved = process.env.SJMR_NATIVE_CONN; delete process.env.SJMR_NATIVE_CONN;
  try { assert.equal(nativeConnection(root).port, 54318); } finally { if (saved !== undefined) process.env.SJMR_NATIVE_CONN = saved; }
});

test("connection files: LAN host, admin role, bad port, weak password refused; errors never contain the password", () => {
  const root = tmp();
  assert.throws(() => NC.writeNativeConnection(root, { host: "192.168.1.5" }, PW), (e) => e.code === "NATIVE_NOT_LOOPBACK");
  assert.throws(() => NC.writeNativeConnection(root, { user: "postgres" }, PW), (e) => e.code === "NATIVE_ROLE");
  assert.throws(() => NC.writeNativeConnection(root, { port: 80 }, PW), (e) => e.code === "NATIVE_CONFIG");
  assert.throws(() => NC.writeNativeConnection(root, {}, "short"), (e) => e.code === "NATIVE_PASSWORD" && !e.message.includes("short"));
  assert.equal(fs.existsSync(path.join(root, "books", "native", "cluster.json")), false);
});

test("connection files: missing = NATIVE_NOT_INSTALLED, damaged = error (never an empty company)", () => {
  const root = tmp();
  assert.throws(() => NC.readNativeConnection(root), (e) => e.code === "NATIVE_NOT_INSTALLED");
  fs.mkdirSync(path.join(root, "books", "native"), { recursive: true });
  fs.writeFileSync(path.join(root, "books", "native", "cluster.json"), "{bad");
  assert.throws(() => NC.readNativeConnection(root), (e) => e.code === "NATIVE_CONFIG");
  fs.writeFileSync(path.join(root, "books", "native", "cluster.json"), JSON.stringify({ port: 54318 }));
  assert.throws(() => NC.readNativeConnection(root), (e) => e.code === "NATIVE_NOT_INSTALLED");
});

function company(root, id, desc) {
  const dir = path.join(root, "books", "companies", id);
  fs.mkdirSync(path.join(dir, "pgdata"), { recursive: true });
  fs.writeFileSync(path.join(dir, "pgdata", "PG_VERSION"), "18\n");
  if (desc) writeDescriptor(dir, desc);
  return { id, name: id.toUpperCase(), path: path.join("books", "companies", id, "pgdata") };
}

test("updater dry run: legacy/ready convert, native skip, unfinished is undone first, damaged blocked, nothing written", () => {
  const root = tmp();
  const companies = [
    company(root, "a"),
    company(root, "b", { engine: "pglite", state: "ready" }),
    company(root, "c", { engine: "native", state: "native-live", native: { database: "sjmr_c_c" } }),
    company(root, "d", { engine: "pglite", state: "frozen" }),
    company(root, "e"),
  ];
  fs.writeFileSync(path.join(root, "books", "companies", "e", "storage.json"), "{bad");
  fs.writeFileSync(path.join(root, "books", "companies.json"), JSON.stringify({ companies }));
  const before = fs.readdirSync(path.join(root, "books", "companies", "a"));
  const plan = planNativeUpdate(root, { freeBytes: 100 * 2 ** 30 });
  assert.deepEqual(plan.companies.map((r) => [r.id, r.action]), [["a", "convert"], ["b", "convert"], ["c", "skip"], ["d", "convert"], ["e", "blocked"]]);
  assert.deepEqual(plan.convert, ["a", "b", "d"]); // d: a move that did not finish is undone first (review H2)
  assert.match(plan.companies[3].reason, /undone first/);
  assert.equal(plan.ok, true);
  assert.deepEqual(fs.readdirSync(path.join(root, "books", "companies", "a")), before, "dry run writes nothing");
  assert.deepEqual(planNativeUpdate(root, { freeBytes: 100 * 2 ** 30, only: ["b"] }).convert, ["b"]);
});

test("updater dry run: client PC does nothing; low or unknown disk blocks", () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "x"), "");
  fs.mkdirSync(path.join(root, "books"));
  fs.writeFileSync(path.join(root, "books", "companies.json"), JSON.stringify({ companies: [company(root, "a")] }));
  assert.equal(planNativeUpdate(root, { role: "client" }).blockers[0].code, "NOT_BOOKS_HOST");
  assert.equal(planNativeUpdate(root, { freeBytes: 1024 }).blockers[0].code, "DISK_LOW");
  assert.equal(planNativeUpdate(root, {}).blockers[0].code, "DISK_UNKNOWN");
});

test("first native save: typed-name dialog, not window.prompt", () => {
  const src = fs.readFileSync(new URL("../src/lib/server-fn-client.ts", import.meta.url), "utf8");
  const fn = src.slice(src.indexOf("async function confirmFirstNativeWrite"), src.indexOf("export async function callOnMainPc"));
  assert.match(fn, /confirmTyped\(/);
  assert.doesNotMatch(fn, /window\.prompt|window\.alert/);
  const dlg = fs.readFileSync(new URL("../src/components/confirm-dialog.tsx", import.meta.url), "utf8");
  assert.match(dlg, /export function TypedConfirmDialog\(/);
  assert.match(dlg, /typedConfirmMatches\(text/);
  const shell = fs.readFileSync(new URL("../src/components/app-shell.tsx", import.meta.url), "utf8");
  assert.match(shell, /<TypedConfirmDialog \/>/);
});

test("slice 3: connection files live under books (kept by the uninstaller); old <root>/native is still read", async () => {
  const { writeNativeConnection, readNativeConnection, nativeDir } = await import("./native-cluster-config.mjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-nd-"));
  writeNativeConnection(root, { port: 54318 }, "x".repeat(32));
  assert.equal(nativeDir(root), path.join(root, "books", "native"));
  assert.equal(fs.existsSync(path.join(root, "native")), false);
  const old = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-nd-"));
  fs.mkdirSync(path.join(old, "native"));
  fs.writeFileSync(path.join(old, "native", "cluster.json"), JSON.stringify({ port: 54318 }));
  fs.writeFileSync(path.join(old, "native", "app.pass"), "y".repeat(32) + "\n");
  assert.equal(readNativeConnection(old).password, "y".repeat(32));
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(old, { recursive: true, force: true });
});
