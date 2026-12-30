// Option B: the elevated package installer. Real zip files, a fake runtime installer and a fake cluster setup.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import * as NB from "./native-binaries.mjs";
import { installPackageFromZip, PACKAGE_INFO_NAME } from "./native-package-install.mjs";
import { main, parseArgs } from "./native-cluster-cli.mjs";
import { buildPgPackage, bundlePgPackage } from "../scripts/pack-pg-package.mjs";
import { createPgPackage, pgPackageRequest } from "./pg-package.mjs";

function makePackage(dir, { tamper = false, badRuntimeHash = false, version = "18.6-1" } = {}) {
  const stage = path.join(dir, "native-addon");
  fs.rmSync(stage, { recursive: true, force: true });
  const pg = path.join(stage, "pgsql");
  for (const rel of NB.REQUIRED_BINARIES) { fs.mkdirSync(path.dirname(path.join(pg, rel)), { recursive: true }); fs.writeFileSync(path.join(pg, rel), `fake ${rel}`); }
  const manifest = NB.writeManifest(pg, { version });
  fs.writeFileSync(path.join(stage, NB.VC_REDIST_NAME), "fake runtime");
  const out = path.join(dir, "SJMR-PostgreSQL-Package-test.zip");
  buildPgPackage({ prepared: { pgDir: pg, vcRedist: path.join(stage, NB.VC_REDIST_NAME), manifest: { version, fileCount: manifest.fileCount, bytes: manifest.bytes } }, outFile: out, build: "abc1234" });
  if (badRuntimeHash) {
    const infoFile = path.join(stage, PACKAGE_INFO_NAME);
    const info = JSON.parse(fs.readFileSync(infoFile, "utf8")); info.vcRedist.sha256 = "0".repeat(64); fs.writeFileSync(infoFile, JSON.stringify(info));
    buildZipAgain(stage, out);
  }
  if (tamper) {
    fs.writeFileSync(path.join(pg, "bin", "postgres.exe"), "changed after the manifest was written");
    buildZipAgain(stage, out);
  }
  return { zip: out, sha256: NB.sha256File(out) };
}
function buildZipAgain(stage, out) {
  fs.rmSync(out, { force: true });
  const r = spawnSync("python3", ["-m", "zipfile", "-c", out, "pgsql", NB.VC_REDIST_NAME, PACKAGE_INFO_NAME], { cwd: stage });
  assert.equal(r.status, 0);
}
function env() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-pkginst-"));
  const install = path.join(dir, "install"); const root = path.join(dir, "data");
  fs.mkdirSync(install, { recursive: true }); fs.mkdirSync(root, { recursive: true });
  return { dir, install, root };
}

test("combined setup installs its real bundled ZIP offline only after a valid entitled licence; retry keeps books", async () => {
  const { dir, install, root } = env();
  try {
    const pkg = makePackage(dir);
    bundlePgPackage({ pkg: { file: pkg.zip, pgVersion: "18.6-1" }, appSource: install });
    fs.writeFileSync(path.join(root, "kept-books.txt"), "synthetic saved books");
    let elevated = 0, vcRan = 0, setupArgs, cancel = true;
    const commands = [];
    const pg = createPgPackage({ dir: path.join(root, "updates"), installDir: install, root, platform: "win32",
      fetchImpl: async () => { throw new Error("No network in this test"); },
      run: async command => {
        elevated++; commands.push(command);
        if (cancel) return { code: 1223 };
        const result = await installPackageFromZip({ zip: path.join(install, "postgresql-bundle.zip"), sha256: pkg.sha256, installDir: install, root, platform: "win32",
          runVc: async () => { vcRan++; return { code: 0 }; }, setup: async args => { setupArgs = args; return { ok: true, port: 54318 }; } });
        return { code: result.ok ? 0 : 20 };
      } });
    const request = licenceState => pgPackageRequest(pg, { action: "install", role: "ADMIN", hostTrusted: true, licenceState });
    const yes = { state: "active", canPost: true, modules: ["postgresEngine"] };
    assert.equal(pg.status().bundled, true);
    for (const licence of [{ state: "none", canPost: false }, { ...yes, state: "expired", canPost: false }, { ...yes, modules: ["licenceV8"] }]) assert.equal((await request(licence)).status, 403); // Fix 761: marked list without PostgreSQL = Standard only
    assert.equal(elevated, 0);
    const local = path.join(install, "postgresql-bundle.zip");
    const bytes = fs.readFileSync(local); const damaged = Buffer.from(bytes); damaged[0] ^= 1; fs.writeFileSync(local, damaged);
    assert.match((await request(yes)).body.error, /damaged/);
    assert.equal(elevated, 0, "same-size bundle tampering is rejected before elevation");
    fs.writeFileSync(local, bytes);
    assert.match((await request(yes)).body.error, /Windows permission was not given/);
    assert.equal(pg.status().installed, false);
    assert.equal(fs.existsSync(path.join(install, "database-engine.json")), false);
    cancel = false;
    const result = await request(yes);
    assert.equal(result.body.ok, true, JSON.stringify(result));
    assert.equal(pg.status().installed, true);
    assert.equal(pg.status().source, "bundle");
    assert.equal(vcRan, 1);
    assert.equal(setupArgs.takeService, false);
    assert.equal(setupArgs.root, root);
    assert.ok(commands.every(c => c.includes(pkg.sha256) && c.includes("postgresql-bundle.zip")));
    assert.equal(fs.readFileSync(path.join(root, "kept-books.txt"), "utf8"), "synthetic saved books");
    assert.match((await request(yes)).body.error, /already installed/);
    assert.equal(elevated, 2, "an installed database is not replaced by the bundled package");
    // Simulate app update: a different bundled version changes only program data, keeping the installed database version and choice.
    const next = makePackage(dir, { version: "18.7-1" });
    bundlePgPackage({ pkg: { file: next.zip, pgVersion: "18.7-1" }, appSource: install });
    assert.equal(pg.status().installedVersion, "18.6-1");
    assert.equal(pg.status().engine, "native");
    assert.match((await request(yes)).body.error, /already installed/);
    assert.equal(elevated, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a good package is checked, installed, set up, and the engine file says native", async () => {
  const { dir, install, root } = env();
  try {
    const pkg = makePackage(dir);
    const log = [];
    let vcRan = 0, setupArgs = null;
    const r = await installPackageFromZip({ zip: pkg.zip, sha256: pkg.sha256, installDir: install, root, user: "PC\\admin", platform: "win32", log: (m) => log.push(m),
      runVc: async () => { vcRan++; return { code: 3010 }; }, setup: async (a) => { setupArgs = a; return { ok: true, port: 54318 }; } });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.version, "18.6-1");
    assert.equal(vcRan, 1, "the runtime installer ran once; 3010 (restart needed) is accepted");
    assert.ok(fs.existsSync(path.join(install, "pgsql", "bin", "postgres.exe")));
    assert.ok(!fs.existsSync(path.join(install, "pgsql-incoming")), "the staging folder is gone");
    assert.equal(JSON.parse(fs.readFileSync(path.join(install, "database-engine.json"), "utf8")).defaultEngine, "native");
    assert.equal(setupArgs.bin, path.join(install, "pgsql", "bin"));
    assert.equal(setupArgs.user, "PC\\admin");
    assert.ok(!log.join("\n").toLowerCase().includes("password"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a wrong hash, a damaged file, a wrong runtime hash and an installed PostgreSQL are all refused and leave nothing behind", async () => {
  const { dir, install, root } = env();
  try {
    const run = (over) => installPackageFromZip({ installDir: install, root, platform: "win32", runVc: async () => ({ code: 0 }), setup: async () => ({ ok: true }), ...over });
    const good = makePackage(dir);
    let r = await run({ zip: good.zip, sha256: "a".repeat(64) });
    assert.equal(r.step, "hash"); assert.match(r.error, /does not match its SHA-256/);
    r = await run({ zip: good.zip, sha256: "nothex" });
    assert.equal(r.ok, false); assert.match(r.error, /expected SHA-256/);
    r = await run({ zip: path.join(dir, "missing.zip"), sha256: good.sha256 });
    assert.match(r.error, /not found/);
    const damaged = makePackage(dir, { tamper: true });
    r = await run({ zip: damaged.zip, sha256: damaged.sha256 });
    assert.equal(r.step, "verify"); assert.match(r.error, /differ|damaged/i);
    const badRuntime = makePackage(dir, { badRuntimeHash: true });
    r = await run({ zip: badRuntime.zip, sha256: badRuntime.sha256 });
    assert.equal(r.step, "verify"); assert.match(r.error, /runtime file/);
    assert.deepEqual(fs.readdirSync(install), [], "nothing was left in the install folder");
    const again = makePackage(dir);
    // Seen on a real PC: ONE leftover postgres.exe of an earlier test is not an install. It is set aside (never deleted) and the package goes in.
    fs.mkdirSync(path.join(install, "pgsql", "bin"), { recursive: true });
    fs.writeFileSync(path.join(install, "pgsql", "bin", "postgres.exe"), "old");
    const logs = [];
    r = await run({ zip: again.zip, sha256: again.sha256, log: (m) => logs.push(m) });
    assert.equal(r.ok, true, JSON.stringify(r));
    const aside = fs.readdirSync(install).filter((n) => /^pgsql-leftover-\d{8}T\d{6}$/.test(n));
    assert.equal(aside.length, 1, "the leftover folder is kept next to the program");
    assert.equal(fs.readFileSync(path.join(install, aside[0], "bin", "postgres.exe"), "utf8"), "old", "the old file is kept, not deleted");
    assert.ok(logs.join("\n").includes(`set aside as ${aside[0]}`));
    assert.equal(NB.verifyPgBinaries(path.join(install, "pgsql"), { full: false }).ok, true, "the package files are in place");
    // a complete, unchanged install is never overwritten here
    const third = makePackage(dir);
    r = await run({ zip: third.zip, sha256: third.sha256 });
    assert.equal(r.step, "installed"); assert.match(r.error, /already installed/);
    assert.equal(fs.readdirSync(install).filter((n) => /^pgsql-leftover-/.test(n)).length, 1, "nothing more was set aside");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("pre-merge review finding 7: a rejected package leaves an old incomplete pgsql folder exactly where it was; a failed setup puts it back", async () => {
  const { dir, install, root } = env();
  const leftover = () => { fs.mkdirSync(path.join(install, "pgsql", "bin"), { recursive: true }); fs.writeFileSync(path.join(install, "pgsql", "bin", "postgres.exe"), "old"); };
  const untouched = () => {
    assert.equal(fs.readFileSync(path.join(install, "pgsql", "bin", "postgres.exe"), "utf8"), "old", "the old file is still in pgsql");
    assert.deepEqual(fs.readdirSync(install).filter((n) => /^pgsql-leftover-/.test(n)), [], "nothing was set aside");
  };
  try {
    leftover();
    const good = makePackage(dir);
    let r = await installPackageFromZip({ zip: good.zip, sha256: "0".repeat(64), installDir: install, root, platform: "win32", runVc: async () => ({ code: 0 }), setup: async () => ({ ok: true }) });
    assert.equal(r.step, "hash"); untouched();
    const damaged = makePackage(dir, { tamper: true });
    r = await installPackageFromZip({ zip: damaged.zip, sha256: damaged.sha256, installDir: install, root, platform: "win32", runVc: async () => ({ code: 0 }), setup: async () => ({ ok: true }) });
    assert.equal(r.step, "verify"); untouched();
    const again = makePackage(dir);
    r = await installPackageFromZip({ zip: again.zip, sha256: again.sha256, installDir: install, root, platform: "win32", runVc: async () => ({ code: 5100 }), setup: async () => ({ ok: true }) });
    assert.equal(r.step, "runtime"); untouched();
    // the setup fails after the new files were put in: the new files go, the old folder comes back
    r = await installPackageFromZip({ zip: again.zip, sha256: again.sha256, installDir: install, root, platform: "win32", runVc: async () => ({ code: 0 }), setup: async () => ({ ok: false, step: "initdb", error: "initdb failed" }) });
    assert.equal(r.step, "initdb"); untouched();
    assert.equal(fs.existsSync(path.join(install, "pgsql", "bin", "initdb.exe")), false, "the new files are gone");
    // and a good install afterwards still sets the old folder aside and keeps it
    r = await installPackageFromZip({ zip: again.zip, sha256: again.sha256, installDir: install, root, platform: "win32", runVc: async () => ({ code: 0 }), setup: async () => ({ ok: true, port: 54318 }) });
    assert.equal(r.ok, true, JSON.stringify(r));
    const aside = fs.readdirSync(install).filter((n) => /^pgsql-leftover-/.test(n));
    assert.equal(aside.length, 1); assert.equal(fs.readFileSync(path.join(install, aside[0], "bin", "postgres.exe"), "utf8"), "old");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a runtime that cannot be installed or a cluster setup that fails removes the new files and keeps the engine file unchanged", async () => {
  const { dir, install, root } = env();
  try {
    const pkg = makePackage(dir);
    let r = await installPackageFromZip({ zip: pkg.zip, sha256: pkg.sha256, installDir: install, root, platform: "win32", runVc: async () => ({ code: 5100 }), setup: async () => ({ ok: true }) });
    assert.equal(r.step, "runtime"); assert.match(r.error, /code 5100/);
    assert.deepEqual(fs.readdirSync(install), []);
    r = await installPackageFromZip({ zip: pkg.zip, sha256: pkg.sha256, installDir: install, root, platform: "win32", runVc: async () => ({ code: 0 }), setup: async () => ({ ok: false, step: "initdb", error: "initdb failed with password=abc123 inside" }) });
    assert.equal(r.step, "initdb");
    assert.doesNotMatch(r.error, /abc123/);
    assert.deepEqual(fs.readdirSync(install), [], "the PostgreSQL files were removed again");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the command line: install-package needs a package file and a SHA-256, and prints OK or the failing step", async () => {
  assert.equal(parseArgs(["install-package", "--root", "C:\\d", "--install", "C:\\i"]).ok, false);
  assert.match(parseArgs(["install-package", "--root", "C:\\d", "--install", "C:\\i", "--zip", "C:\\p.zip"]).bad, /hash/);
  const parsed = parseArgs(["install-package", "--root", "C:\\d", "--install", "C:\\i", "--zip", "C:\\p.zip", "--hash", "b".repeat(64)]);
  assert.equal(parsed.ok, true); assert.equal(parsed.zip, "C:\\p.zip");
  const lines = [];
  const code = await main(["install-package", "--root", "/d", "--install", "/i", "--zip", "/p.zip", "--hash", "b".repeat(64)], { log: (l) => lines.push(l), installPackage: async () => ({ ok: true, version: "18.6-1" }) });
  assert.equal(code, 0); assert.match(lines.join("\n"), /\[native-setup\] OK install-package 18\.6-1/);
  const bad = await main(["install-package", "--root", "/d", "--install", "/i", "--zip", "/p.zip", "--hash", "b".repeat(64)], { log: (l) => lines.push(l), installPackage: async () => ({ ok: false, step: "hash", error: "no" }) });
  assert.equal(bad, 20); assert.match(lines.join("\n"), /FAILED step=hash/);
});

test("--take-service yes reaches the setup step; without it the setup is told not to take the service", async () => {
  const { dir, install, root } = env();
  try {
    const pkg = makePackage(dir);
    const base = { zip: pkg.zip, sha256: pkg.sha256, installDir: install, root, user: "PC\\admin", platform: "win32", runVc: async () => ({ code: 0 }) };
    let seen = null;
    await installPackageFromZip({ ...base, setup: async (a) => { seen = a; return { ok: true, port: 54318 }; } });
    assert.equal(seen.takeService, false);
    fs.rmSync(path.join(install, "pgsql"), { recursive: true, force: true });
    await installPackageFromZip({ ...base, takeService: true, setup: async (a) => { seen = a; return { ok: true, port: 54318 }; } });
    assert.equal(seen.takeService, true);
    const o = parseArgs(["install-package", "--root", "C:\\d", "--install", "C:\\i", "--zip", "C:\\p.zip", "--hash", "a".repeat(64), "--take-service", "yes"]);
    assert.equal(o.ok, true); assert.equal(o.takeService, true);
    const p = parseArgs(["install-package", "--root", "C:\\d", "--install", "C:\\i", "--zip", "C:\\p.zip", "--hash", "a".repeat(64)]);
    assert.equal(p.takeService, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
