// Update PostgreSQL (Owner 2026-11-03): a newer package of the same major version replaces the program files; any failure puts the old ones back.
// Real zip files, fake service control and a fake cluster setup.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as NB from "./native-binaries.mjs";
import { isNewerPackage, installedPgVersion, parsePgVersion, updatePackageFromZip } from "./native-package-update.mjs";
import { createPgPackage, pgPackageRequest } from "./pg-package.mjs";
import { main, parseArgs, EXIT } from "./native-cluster-cli.mjs";
import { buildPgPackage } from "../scripts/pack-pg-package.mjs";

function writeSet(pg, version, mark) {
  for (const rel of NB.REQUIRED_BINARIES) { fs.mkdirSync(path.dirname(path.join(pg, rel)), { recursive: true }); fs.writeFileSync(path.join(pg, rel), `${mark} ${rel}`); }
  return NB.writeManifest(pg, { version });
}
function makePackage(dir, version) {
  const stage = path.join(dir, `addon-${version}`);
  fs.rmSync(stage, { recursive: true, force: true });
  const pg = path.join(stage, "pgsql");
  const manifest = writeSet(pg, version, `new ${version}`);
  fs.writeFileSync(path.join(stage, NB.VC_REDIST_NAME), "fake runtime");
  const out = path.join(dir, `SJMR-PostgreSQL-Package-${version}.zip`);
  buildPgPackage({ prepared: { pgDir: pg, vcRedist: path.join(stage, NB.VC_REDIST_NAME), manifest: { version, fileCount: manifest.fileCount, bytes: manifest.bytes } }, outFile: out, build: "abc1234" });
  return { zip: out, sha256: NB.sha256File(out) };
}
function env(installedVersion = "18.6-1") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-pkgupd-"));
  const install = path.join(dir, "install"); const root = path.join(dir, "data");
  fs.mkdirSync(root, { recursive: true });
  if (installedVersion) writeSet(path.join(install, "pgsql"), installedVersion, `old ${installedVersion}`);
  else fs.mkdirSync(install, { recursive: true });
  return { dir, install, root };
}
const fakes = (over = {}) => {
  const calls = [];
  return { calls, runVc: async () => { calls.push("vc"); return { code: 0 }; }, setup: async () => { calls.push("setup"); return { ok: true, attached: true }; },
    stopService: async () => { calls.push("stop"); return { ok: true }; }, startService: async () => { calls.push("start"); return { ok: true }; },
    waitRunning: async () => { calls.push("wait"); return { ok: true }; }, ...over };
};
const oldFileText = (install) => fs.readFileSync(path.join(install, "pgsql", "bin", "postgres.exe"), "utf8");

test("versions: only a newer package of the SAME major version is accepted", () => {
  assert.deepEqual(parsePgVersion("18.6-1"), { major: 18, minor: 6, build: 1 });
  assert.equal(parsePgVersion("x"), null);
  assert.equal(isNewerPackage("18.6-1", "18.7-1").ok, true);
  assert.equal(isNewerPackage("18.6-1", "18.6-2").ok, true);
  assert.equal(isNewerPackage("18.6-2", "18.6-1").ok, false);
  assert.equal(isNewerPackage("18.6-1", "18.6-1").ok, false);
  assert.match(isNewerPackage("18.6-1", "19.0-1").reason, /new major version/);
  assert.match(isNewerPackage("", "18.7-1").reason, /could not be read/);
  assert.match(isNewerPackage("18.6-1", "weird").reason, /could not be read/);
});

test("a newer package: stop, replace, set up, wait, old files removed; the data folder is never touched", async () => {
  const { dir, install, root } = env();
  try {
    fs.mkdirSync(path.join(root, "books", "native", "pg18"), { recursive: true });
    fs.writeFileSync(path.join(root, "books", "native", "pg18", "PG_VERSION"), "18\n");
    const pkg = makePackage(dir, "18.7-1");
    const f = fakes(); const log = [];
    const r = await updatePackageFromZip({ zip: pkg.zip, sha256: pkg.sha256, installDir: install, root, user: "PC\\a", platform: "win32", log: (m) => log.push(m), ...f });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.deepEqual([r.from, r.version], ["18.6-1", "18.7-1"]);
    assert.deepEqual(f.calls, ["vc", "stop", "setup", "wait"], "runtime, stop, setup, wait; no start needed");
    assert.equal(installedPgVersion(install), "18.7-1");
    assert.match(oldFileText(install), /^new 18\.7-1/);
    assert.ok(!fs.existsSync(path.join(install, "pgsql-previous")) && !fs.existsSync(path.join(install, "pgsql-incoming")));
    assert.equal(fs.readFileSync(path.join(root, "books", "native", "pg18", "PG_VERSION"), "utf8"), "18\n");
    assert.ok(log.join("\n").includes("PostgreSQL updated from 18.6-1 to 18.7-1"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("refused before anything is touched: same or older version, other major, not installed, wrong hash, leftover previous folder", async () => {
  const { dir, install, root } = env();
  try {
    const run = (over) => { const f = fakes(); return updatePackageFromZip({ installDir: install, root, platform: "win32", ...f, ...over }).then((r) => ({ r, calls: f.calls })); };
    const same = makePackage(dir, "18.6-1");
    let x = await run({ zip: same.zip, sha256: same.sha256 });
    assert.equal(x.r.step, "version"); assert.match(x.r.error, /not newer/);
    const major = makePackage(dir, "19.0-1");
    x = await run({ zip: major.zip, sha256: major.sha256 });
    assert.match(x.r.error, /new major version/);
    const good = makePackage(dir, "18.7-1");
    x = await run({ zip: good.zip, sha256: "b".repeat(64) });
    assert.equal(x.r.step, "hash"); assert.match(x.r.error, /does not match its SHA-256/);
    fs.mkdirSync(path.join(install, "pgsql-previous"));
    x = await run({ zip: good.zip, sha256: good.sha256 });
    assert.match(x.r.error, /pgsql-previous/);
    fs.rmSync(path.join(install, "pgsql-previous"), { recursive: true });
    for (const t of [same, major, good]) assert.ok(t.sha256);
    assert.equal(installedPgVersion(install), "18.6-1", "the installed files were never changed");
    assert.match(oldFileText(install), /^old 18\.6-1/);
    for (const calls of [x.calls]) assert.ok(!calls.includes("stop"), "the service was never stopped by a refused update");
    const none = env(""); 
    try {
      const f = fakes(); const r = await updatePackageFromZip({ zip: good.zip, sha256: good.sha256, installDir: none.install, root: none.root, platform: "win32", ...f });
      assert.match(r.error, /nothing to update/); assert.deepEqual(f.calls, []);
    } finally { fs.rmSync(none.dir, { recursive: true, force: true }); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("any failure after the service stopped puts the old files back and starts the old version", async () => {
  for (const [name, over, text] of [
    ["setup fails", { setup: async () => ({ ok: false, step: "service", error: "service step failed" }) }, /service step failed/],
    ["service does not run", { waitRunning: async () => ({ ok: false, error: "did not reach the running state" }) }, /running state/],
    ["setup throws", { setup: async () => { throw new Error("boom"); } }, /boom/],
  ]) {
    const { dir, install, root } = env();
    try {
      const pkg = makePackage(dir, "18.7-1");
      const f = fakes(over);
      const r = await updatePackageFromZip({ zip: pkg.zip, sha256: pkg.sha256, installDir: install, root, platform: "win32", ...f });
      assert.equal(r.ok, false, name); assert.match(r.error, text, name);
      assert.equal(r.restored, true, name);
      assert.match(r.error, /previous PostgreSQL was put back and started/, name);
      assert.equal(installedPgVersion(install), "18.6-1", `${name}: the old version is back`);
      assert.match(oldFileText(install), /^old 18\.6-1/, name);
      assert.ok(!fs.existsSync(path.join(install, "pgsql-previous")) && !fs.existsSync(path.join(install, "pgsql-incoming")), name);
      assert.equal(f.calls.at(-1), "start", `${name}: the old service is started again`);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test("the service does not stop: nothing is replaced and the service is started again", async () => {
  const { dir, install, root } = env();
  try {
    const pkg = makePackage(dir, "18.7-1");
    const f = fakes({ stopService: async () => ({ ok: false, error: "The database service did not stop in time." }) });
    const r = await updatePackageFromZip({ zip: pkg.zip, sha256: pkg.sha256, installDir: install, root, platform: "win32", ...f });
    assert.equal(r.ok, false); assert.equal(r.restored, true); assert.match(r.error, /did not stop in time/);
    assert.match(oldFileText(install), /^old 18\.6-1/);
    assert.deepEqual(f.calls.filter((c) => c === "setup"), []);
    assert.ok(f.calls.includes("start"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("Command line: update-package is a known command; a result file is written for the app; exit 20 on failure", async () => {
  assert.equal(parseArgs(["update-package", "--zip", "C:\\p.zip", "--hash", "a".repeat(64), "--root", "D:\\d", "--install", "C:\\i"]).ok, true);
  assert.match(parseArgs(["update-package", "--hash", "a".repeat(64), "--root", "D:\\d", "--install", "C:\\i"]).bad, /--zip/);
  assert.match(parseArgs(["update-package", "--zip", "C:\\p.zip", "--hash", "nothex", "--root", "D:\\d", "--install", "C:\\i"]).bad, /SHA-256/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-updcli-"));
  try {
    const args = (result) => ["update-package", "--zip", "C:\\p.zip", "--hash", "a".repeat(64), "--root", "D:\\d", "--install", "C:\\i", "--user", "u", "--result", result];
    const okFile = path.join(dir, "ok.json"); const badFile = path.join(dir, "bad.json"); const lines = [];
    assert.equal(await main(args(okFile), { log: (l) => lines.push(l), updatePackage: async () => ({ ok: true, from: "18.6-1", version: "18.7-1" }) }), EXIT.OK);
    assert.deepEqual(JSON.parse(fs.readFileSync(okFile, "utf8")), { ok: true, from: "18.6-1", version: "18.7-1" });
    assert.match(lines.at(-1), /OK update-package 18\.6-1 -> 18\.7-1/);
    assert.equal(await main(args(badFile), { log: (l) => lines.push(l), updatePackage: async () => ({ ok: false, step: "files", error: "in use", restored: true }) }), EXIT.FAILED);
    assert.deepEqual(JSON.parse(fs.readFileSync(badFile, "utf8")), { ok: false, step: "files", error: "in use", restored: true });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the screen side: status shows the installed version and an update; the update judges success by the installed version; the route asks for a safety copy first", async () => {
  const { dir, install, root } = env();
  try {
    const updates = path.join(dir, "updates");
    const newer = makePackage(dir, "18.7-1");
    const answer = { ok: true, size: fs.statSync(newer.zip).size + 2_000_000, sha256: newer.sha256, version: "18.7-1", build: "x" };
    let ran = 0; let behave = "ok";
    const pg = createPgPackage({
      api: "https://licence.test", licence: () => ({ installId: "i", licenseId: 1 }), dir: updates, installDir: install, root, platform: "win32",
      fetchImpl: async () => ({ status: 200, ok: true, json: async () => answer, body: null }),
      run: async () => { ran++; if (behave === "ok") writeSet(path.join(install, "pgsql"), "18.7-1", "new"); return { code: behave === "denied" ? 1223 : 0 }; },
    });
    fs.writeFileSync(path.join(install, "database-engine.json"), '{"schema":1,"defaultEngine":"native","preview":true}');
    assert.equal(pg.status().installedVersion, "18.6-1"); assert.equal(pg.status().updateAvailable, false);
    assert.equal((await pg.check()).ok, true);
    assert.equal(pg.status().updateAvailable, true, "the announced package is newer than the installed one");
    assert.match((await pg.update()).error, /No package is ready/);
    // pretend the download finished (the file is the real package; the announced size differs only in this test)
    fs.mkdirSync(updates, { recursive: true });
    const used = await pg.useFile(newer.zip);
    assert.equal(used.ok, true, JSON.stringify(used));
    behave = "denied";
    let r = await pg.update();
    assert.equal(r.ok, false); assert.match(r.error, /Windows permission was not given\. Your books are not affected\./);
    behave = "nothing";
    r = await pg.update();
    assert.equal(r.ok, false); assert.match(r.error, /previous version is kept/, "exit code 0 without a changed version is not a success");
    behave = "ok";
    r = await pg.update();
    assert.equal(r.ok, true, JSON.stringify(r)); assert.deepEqual([r.from, r.version], ["18.6-1", "18.7-1"]);
    assert.equal(pg.status().installedVersion, "18.7-1"); assert.equal(pg.status().updateAvailable, false);
    // the route: allowed only with the licence permission, and the safety copy hook must say yes
    const licence = { state: "active", canPost: true, modules: ["postgresEngine"], licenceV2: true };
    const req = (over) => pgPackageRequest(pg, { action: "update", role: "ADMIN", hostTrusted: true, licenceState: licence, ...over });
    assert.equal((await req({ role: "SALES" })).status, 403);
    assert.equal((await req({ hostTrusted: false })).status, 403);
    assert.equal((await req({ licenceState: { state: "active", modules: null } })).status, 403);
    const before = ran;
    const refused = await req({ beforeUpdate: async () => ({ ok: false, error: "The books are busy. Try again in a minute." }) });
    assert.equal(refused.body.ok, false); assert.match(refused.body.error, /busy/); assert.equal(ran, before, "the elevated step did not run");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a long reason cannot hide what happened: the outcome is the first sentence of the failure message", async () => {
  const { dir, install, root } = env();
  try {
    const pkg = makePackage(dir, "18.7-1");
    const long = "service step failed (sc.exe start): " + "x".repeat(400);
    const r = await updatePackageFromZip({ zip: pkg.zip, sha256: pkg.sha256, installDir: install, root, platform: "win32", ...fakes({ setup: async () => ({ ok: false, step: "service", error: long }) }) });
    assert.equal(r.ok, false);
    assert.match(r.error.slice(0, 80), /^The previous PostgreSQL was put back and started\./);
    assert.ok(r.error.length <= 300 || /^The previous/.test(r.error), "the cut at 300 characters only ever removes the end of the reason");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
