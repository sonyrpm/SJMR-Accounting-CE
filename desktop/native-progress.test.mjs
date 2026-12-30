// The lock bar of the Companies screen shows how far an elevated PostgreSQL operation is. The position comes from the step's own log lines;
// the sample lines below are the real ones of the Hyper-V runs of 2026-11-04 (install, update, move).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { progressFromLines, readNativeProgress, withCreep, appendCliLog } from "./native-cli-log.mjs";
import { trackNativeOp, nativeProgressNow } from "./books-server.mjs";

const L = (t) => `2026-11-04T10:55:49.000Z [native-setup] ${t}`;

test("install: the position follows the real steps, from 0 to 1, and never goes backwards on repeated lines", () => {
  const steps = ["checking the package file [0 s]", "checking every file [56 s]", "installing the Microsoft Visual C++ runtime [66 s]", "setting up the PostgreSQL database service [78 s]", "step initdb [79 s]", "step config [93 s]", "step start [93 s]", "step program-files [94 s]", "program files are read-only for standard users [104 s]", "step service-access [104 s]", "step service [104 s]", "cluster ready on 127.0.0.1:54318 [108 s]", "OK install-package 18.6-1"];
  let last = -1;
  for (let i = 1; i <= steps.length; i++) {
    const p = progressFromLines("install-package", steps.slice(0, i).map(L));
    assert.ok(typeof p.fraction === "number" && p.fraction >= last, `${steps[i - 1]} -> ${p.fraction}`);
    assert.ok(p.label, "every step has a plain label");
    last = p.fraction;
  }
  assert.equal(last, 1);
  assert.equal(progressFromLines("install-package", [L("checking the package file [0 s]")]).fraction, 0);
  assert.equal(progressFromLines("install-package", [L("step service-access [104 s]")]).fraction, null, "service-access is not the service step");
});

test("update and move have their own tables; a rollback is named", () => {
  assert.equal(progressFromLines("update-package", [L("checking the package file [0 s]"), L("stopping the database service [57 s]")]).label, "Stopping the database service");
  const rb = progressFromLines("update-package", [L("waiting for the updated database to run [75 s]"), L("going back to the previous PostgreSQL files [186 s]")]);
  assert.match(rb.label, /previous version/);
  const mv = ["an earlier move did not finish; undoing it first", "step preflight", "step freeze", "step safety-copy", "step export", "step load", "step verify", "step publish", "step unfreeze", "OK convert moved sjmr_c_x"];
  let last = -1;
  for (let i = 1; i <= mv.length; i++) { const p = progressFromLines("convert", mv.slice(0, i).map(L)); assert.ok(p.fraction >= last); last = p.fraction; }
  assert.equal(last, 1);
});

test("unknown kinds, lines without the step marker and no lines give no position (the bar then shows stripes)", () => {
  for (const p of [progressFromLines("back", [L("OK switch-back x")]), progressFromLines("convert", []), progressFromLines("convert", ["2026 something step load"])]) {
    assert.equal(p.fraction, null); assert.equal(p.label, "");
  }
});

test("a long step moves slowly towards the next one and never reaches it (the safety copy took 279 s on a real PC)", () => {
  const at = Date.parse("2026-11-04T13:01:03.680Z");
  const p = progressFromLines("convert", ["2026-11-04T13:01:03.680Z [native-setup] step safety-copy"]);
  assert.equal(p.fraction, 0.1); assert.equal(p.next, 0.83);
  const now0 = withCreep(p, at).fraction, now90 = withCreep(p, at + 90_000).fraction, now600 = withCreep(p, at + 600_000).fraction;
  assert.equal(now0, 0.1);
  assert.ok(now90 > 0.3 && now90 < 0.83, String(now90));
  assert.ok(now600 > now90 && now600 < 0.83, "approaches the next step, never reaches it");
  assert.equal(withCreep({ fraction: 1, label: "Done", since: at, next: null }, at + 1e6).fraction, 1, "the last step has nothing to creep to");
  assert.equal(withCreep({ fraction: null, label: "", since: null, next: null }).fraction, null);
});

test("readNativeProgress reads only what was written after the mark", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "np-"));
  fs.mkdirSync(path.join(root, "books", "native"), { recursive: true });
  appendCliLog(root, "[native-setup] step load");
  const mark = fs.statSync(path.join(root, "books", "native", "cli.log")).size;
  const first = readNativeProgress(root, "convert", 0).fraction; assert.ok(first >= 0.84 && first < 0.85, String(first)); // a fresh line has hardly crept
  assert.equal(readNativeProgress(root, "convert", mark).fraction, null, "an older run is not this run");
  appendCliLog(root, "[native-setup] step verify");
  const second = readNativeProgress(root, "convert", mark).fraction; assert.ok(second >= 0.92 && second < 0.93, String(second));
  assert.equal(readNativeProgress(path.join(root, "nothing"), "convert", 0).fraction, null);
});

test("the main PC remembers the running operation, refuses a second one and keeps how the last one ended", async () => {
  assert.equal(nativeProgressNow().active, false);
  await trackNativeOp("convert", "Moving A", async () => {
    const now = nativeProgressNow();
    assert.equal(now.active, true); assert.equal(now.title, "Moving A"); assert.equal(now.kind, "convert");
    await assert.rejects(trackNativeOp("convert", "Moving B", async () => 1), /Another database operation is running/);
  });
  const after = nativeProgressNow();
  assert.equal(after.active, false); assert.equal(after.last.ok, true); assert.equal(after.last.title, "Moving A");
  await assert.rejects(trackNativeOp("convert", "Moving C", async () => { throw new Error("preflight: database x already exists"); }), /already exists/);
  const failed = nativeProgressNow();
  assert.equal(failed.active, false); assert.equal(failed.last.ok, false); assert.match(failed.last.error, /already exists/);
  await trackNativeOp("install-package", "Setting up", async () => ({ body: { ok: false, error: "The package file does not match" } }), (a) => (a.body.ok === false ? a.body.error : ""));
  assert.equal(nativeProgressNow().last.ok, false);
  assert.match(nativeProgressNow().last.error, /does not match/);
});
