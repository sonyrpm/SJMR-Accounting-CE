// Option B (Owner 2026-11-03): the PostgreSQL files are a separate package, not part of the Standard setup.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildPgPackage, bundlePgPackage, PACKAGE_INFO_NAME } from "./pack-pg-package.mjs";
import { buildInstallPlan } from "./installer-parts.mjs";
import { buildPostgresBlock, buildPublishedReleaseRecord, buildReleaseRecord, POSTGRES_PACKAGE_RE } from "./release-manifest.mjs";
import { retainGeneratedPackages } from "./retain-release.mjs";
import * as NB from "../desktop/native-binaries.mjs";

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-pgpkg-"));
  const stage = path.join(dir, "native-addon");
  fs.mkdirSync(path.join(stage, "pgsql", "bin"), { recursive: true });
  fs.writeFileSync(path.join(stage, "pgsql", "bin", "postgres.exe"), "fake postgres");
  fs.writeFileSync(path.join(stage, "pgsql", "sjmr-pg-manifest.json"), JSON.stringify({ version: "18.6-1", fileCount: 1, bytes: 13 }));
  fs.writeFileSync(path.join(stage, "pg-plan.nsh"), "not part of the package");
  fs.writeFileSync(path.join(stage, NB.VC_REDIST_NAME), "fake runtime");
  return { dir, prepared: { pgDir: path.join(stage, "pgsql"), vcRedist: path.join(stage, NB.VC_REDIST_NAME), manifest: { version: "18.6-1", fileCount: 1, bytes: 13 } } };
}

test("the package zip holds the PostgreSQL files, the runtime and its info, and nothing of the setup plan", () => {
  const { dir, prepared } = fixture();
  try {
    const out = path.join(dir, "artifacts", "SJMR-PostgreSQL-Package-2026-11-03_1200.zip");
    const built = buildPgPackage({ prepared, outFile: out, build: "abc1234" });
    assert.equal(built.pgVersion, "18.6-1");
    const list = spawnSync("python3", ["-m", "zipfile", "-l", out], { encoding: "utf8" }).stdout;
    assert.match(list, /pgsql\/bin\/postgres\.exe/);
    assert.match(list, /pgsql\/sjmr-pg-manifest\.json/);
    assert.match(list, new RegExp(NB.VC_REDIST_NAME.replace(/\./g, "\\.")));
    assert.match(list, new RegExp(PACKAGE_INFO_NAME.replace(/\./g, "\\.")));
    assert.doesNotMatch(list, /pg-plan\.nsh/);
    const info = JSON.parse(fs.readFileSync(path.join(path.dirname(prepared.pgDir), PACKAGE_INFO_NAME), "utf8"));
    assert.equal(info.format, 1);
    assert.equal(info.build, "abc1234");
    assert.equal(info.vcRedist.sha256, NB.sha256File(prepared.vcRedist));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("release.json carries a postgres block; the published record names the fixed R2 objects and binds each to its ETag", async () => {
  const { dir, prepared } = fixture();
  try {
    const stamp = "2026-11-03_1200";
    const pkg = buildPgPackage({ prepared, outFile: path.join(dir, `SJMR-PostgreSQL-Package-${stamp}.zip`), build: "abc1234" });
    const setup = path.join(dir, `SJMR-Accounting-Setup-${stamp}.exe`);
    fs.writeFileSync(setup, Buffer.alloc(1_100_000, 7));
    const desktop = path.join(dir, "sjmr-desktop.json");
    fs.writeFileSync(desktop, JSON.stringify({ version: "2026.11.03", commit: "abc1234", built: "2026-11-03T12:00:00Z" }));
    const record = await buildReleaseRecord({ setupPath: setup, desktopJsonPath: desktop, postgres: { packagePath: pkg.file, pgVersion: pkg.pgVersion } });
    assert.equal(record.postgres.file, `SJMR-PostgreSQL-Package-${stamp}.zip`);
    assert.equal(record.postgres.version, "18.6-1");
    assert.equal(record.postgres.build, "abc1234");
    assert.match(record.postgres.sha256, /^[0-9a-f]{64}$/);
    assert.equal(record.postgres.size, fs.statSync(pkg.file).size);
    assert.ok(POSTGRES_PACKAGE_RE.test(record.postgres.file));
    const plain = await buildReleaseRecord({ setupPath: setup, desktopJsonPath: desktop });
    assert.equal("postgres" in plain, false, "no package = no block (old shape)");
    const releasePath = path.join(dir, "release.json");
    fs.writeFileSync(releasePath, JSON.stringify(record));
    const published = await buildPublishedReleaseRecord({ setupPath: setup, releasePath, packagePath: pkg.file });
    assert.equal(published.file, "SjmrAccounting.exe");
    assert.equal(published.postgres.file, "SjmrPostgres.zip");
    assert.match(published.etag, /^[0-9a-f]{32}$/);
    assert.match(published.postgres.etag, /^[0-9a-f]{32}$/);
    await assert.rejects(() => buildPublishedReleaseRecord({ setupPath: setup, releasePath }), /package that was not given/);
    fs.appendFileSync(pkg.file, "x");
    await assert.rejects(() => buildPublishedReleaseRecord({ setupPath: setup, releasePath, packagePath: pkg.file }), /does not match release\.json/);
    await assert.rejects(() => buildPostgresBlock({ packagePath: path.join(dir, "other.zip"), pgVersion: "18.6-1" }), /Unexpected PostgreSQL package name/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("old packages are cleaned up, the current setup and package stay", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-pgkeep-"));
  try {
    for (const n of ["SJMR-PostgreSQL-Package-old.zip", "SJMR-PostgreSQL-Package-new.zip", "SJMR-Accounting-Setup-old.exe", "SJMR-Accounting-Setup-new.exe", "keep.txt"]) fs.writeFileSync(path.join(dir, n), "x");
    retainGeneratedPackages([dir], new Set(["SJMR-PostgreSQL-Package-new.zip", "SJMR-Accounting-Setup-new.exe"]), { verified: true });
    assert.deepEqual(fs.readdirSync(dir).sort(), ["SJMR-Accounting-Setup-new.exe", "SJMR-PostgreSQL-Package-new.zip", "keep.txt"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the packer includes the offline package by default without enabling PostgreSQL before activation", () => {
  const pack = read("scripts/pack-windows.mjs");
  assert.match(pack, /SJMR_PACK_NATIVE_IN_SETUP !== "0"\) bundlePgPackage\(\{ pkg: pgPackage, appSource: OUT_DIR \}\)/);
  assert.match(pack, /compileNsis\(OUT_DIR, datedPath\);/);
  assert.match(pack, /pgPackage = buildPgPackage\(/);
  assert.match(pack, /postgres: pgPackage \? \{ packagePath: pgPackage\.file/);
  assert.match(pack, /new Set\(\[datedName, pgPackageName,/);
  assert.match(pack, /SJMR-PostgreSQL-Package-\.\*\\\.zip\$\/i\.test\(name\)/, "an older package is cleared at the start");
});

test("the bundled ZIP and descriptor are copied by the real installer plan without live PostgreSQL files", () => {
  const { dir, prepared } = fixture();
  try {
    const pkg = buildPgPackage({ prepared, outFile: path.join(dir, "package.zip"), build: "test" });
    const appSource = path.join(dir, "app");
    const info = bundlePgPackage({ pkg, appSource });
    assert.equal(info.sha256, NB.sha256File(pkg.file));
    assert.equal(info.size, fs.statSync(pkg.file).size);
    assert.equal(info.version, "18.6-1");
    assert.deepEqual(fs.readFileSync(path.join(appSource, "postgresql-bundle.zip")), fs.readFileSync(pkg.file));
    const plan = buildInstallPlan(appSource).text;
    assert.match(plan, /postgresql-bundle\.zip/);
    assert.match(plan, /postgresql-bundle\.json/);
    assert.doesNotMatch(plan, /pgsql\\/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the setup shows no database page without PostgreSQL files and an update keeps a PostgreSQL PC on PostgreSQL", () => {
  const nsi = read("desktop/installer/sjmr-installer.nsi");
  const page = nsi.slice(nsi.indexOf("Function EnginePage"), nsi.indexOf("FunctionEnd", nsi.indexOf("Function EnginePage")));
  assert.match(page, /!ifndef PG_SOURCE\s+Abort\s+!endif\s+Call UpdatePagePre/, "no PostgreSQL files in the setup = the page is skipped");
  const flow = nsi.slice(nsi.indexOf("!ifdef PG_SOURCE\n      Call InstallNativeAddon"), nsi.indexOf("Call WriteEngineChoice"));
  assert.match(flow, /\$\{If\} \$PgFilesOk == "1"\s+\$\{AndIf\} \$PgData == "1"[\s\S]*?Call SetupNativeCluster[\s\S]*?\$\{Else\}[\s\S]*?StrCpy \$Engine "pglite"/, "the existing cluster is attached only with complete files and PostgreSQL books, and only when Attach was chosen");
  assert.match(flow, /Attach chosen/);
});

test("an existing PostgreSQL install that cannot be attached again keeps its engine and gets its own message (not 'stays on Standard')", () => {
  const nsi = read("desktop/installer/sjmr-installer.nsi");
  assert.match(nsi, /Var NativeKeep/);
  assert.match(nsi, /StrCpy \$NativeKeep "1"\s+Call SetupNativeCluster/);
  const fn = nsi.slice(nsi.indexOf("Function SetupNativeCluster"), nsi.indexOf("FunctionEnd", nsi.indexOf("Function SetupNativeCluster")));
  const keep = fn.slice(fn.indexOf('${If} $NativeKeep == "1"'), fn.indexOf("${Else}", fn.indexOf('${If} $NativeKeep == "1"')));
  assert.match(keep, /nothing in them was changed/);
  assert.doesNotMatch(keep, /StrCpy \$Engine "pglite"/, "the engine is not reset to Standard");
  const other = fn.slice(fn.indexOf("${Else}", fn.indexOf('${If} $NativeKeep == "1"')));
  assert.match(other, /stays on Standard[\s\S]*StrCpy \$Engine "pglite"/, "a fresh PostgreSQL choice that fails still stays Standard");
});

test("Owner 2026-11-03: the setup asks before it touches a database (code 22 on a Standard update)", () => {
  const nsi = read("desktop/installer/sjmr-installer.nsi");
  // page order: data folder, then the database page (with the optional compatibility check button)
  const order = ["Page custom DataPage", "Page custom DbFoundPage DbFoundPageLeave", "Page custom EnginePage"].map((x) => nsi.indexOf(x));
  assert.ok(order.every((i) => i > 0) && order.every((v, i) => !i || v > order[i - 1]), "page order");
  const page = nsi.slice(nsi.indexOf("Function DbFoundPage\n"), nsi.indexOf("Function DbFoundPageLeave"));
  assert.match(page, /\$\{If\} \$PgData == "1"[\s\S]*Keep my databases[\s\S]*\$\{Else\}[\s\S]*does not install or change a database/, "no PostgreSQL books in the selected data folder = no question, only the statement");
  assert.match(page, /Keep my databases as they are/);
  assert.match(page, /EnableWindow \$RadioAttach 0/, "Attach is greyed while the program files are incomplete");
  // the only place the cluster is started: Section, after ResolveEngine, and only for engine native (= Attach chosen or a fresh choice)
  assert.equal((nsi.match(/Call SetupNativeCluster/g) || []).length, 2);
  // the data folder is checked again when it changes
  assert.match(nsi, /Function DataPageLeave\n[^\n]*\n\s+StrCpy \$EngineResolved "0"/);
  // nothing is deleted behind the person's back, and an existing database leaves the engine file alone
  assert.doesNotMatch(nsi, /RMDir \/r "\$INSTDIR\\pgsql"\n\s+\$\{EndIf\}\n\s+Call WriteEngineChoice/);
  assert.match(nsi, /\$\{If\} \$DbKeep == "1"\s+!insertmacro SetupLog "Database engine file left as it is"\s+Return/);
  // failure text is a sentence, never only a code
  const fn = nsi.slice(nsi.indexOf("Function SetupNativeCluster"), nsi.indexOf("FunctionEnd", nsi.indexOf("Function SetupNativeCluster")));
  assert.match(fn, /\$\{If\} \$0 == 22\s+StrCpy \$2 "The PostgreSQL program files in the install folder are incomplete\."/);
});

test("an update with Keep: the database service setup stopped is started again, program files get their protection back, nothing else is touched", async () => {
  const stopAll = read("desktop/installer/stop-all.ps1");
  // the PostgreSQL service is remembered when setup stops it and started again at the end, independent of the VPN service
  assert.match(stopAll, /function Stop-Postgres\(\$state\)/);
  assert.match(stopAll, /Add-Member -NotePropertyName pgWasRunning -NotePropertyValue \$true -Force/);
  const finish = stopAll.slice(stopAll.indexOf("} else {\n  $state = Read-State"));
  assert.ok(finish.indexOf("pgWasRunning") < finish.indexOf("Nothing to restore."), "restored before the VPN early exit");
  assert.match(finish, /Start-Service -Name 'SJMR-PostgreSQL'[\s\S]*WaitForStatus\('Running'/);
  assert.match(finish, /restore FAILED; it has not been marked finished'; exit 6/, "a failed database restart is reported, never marked restored");
  assert.match(finish, /Run-Sc @\('qc', 'SJMR-PostgreSQL'\)/);
  assert.ok(finish.indexOf("Add-Member -NotePropertyName pgFinished") > finish.indexOf("restore FAILED"), "mark finished only after PostgreSQL is Running");
  const nsi = read("desktop/installer/sjmr-installer.nsi");
  assert.match(nsi, /\$DbKeep == "1"\s+\$\{AndIf\} \$PgData == "1"[\s\S]{0,600}native-cluster-cli\.mjs" protect --root "\$DataDir" --install "\$INSTDIR"/);
  const { parseArgs, EXIT, main } = await import("../desktop/native-cluster-cli.mjs");
  assert.equal(parseArgs(["protect", "--root", "D:\\Data", "--install", "C:\\SJMR"]).ok, true);
  // the package install log carries the seconds since its start, so a slow step is visible (the Windows VM took 6.5 minutes and nobody could tell where)
  const lines = [];
  const code = await main(["install-package", "--zip", "C:\\p.zip", "--hash", "a".repeat(64), "--root", "D:\\Data", "--install", "C:\\SJMR", "--user", "u"], {
    log: (l) => lines.push(l), installPackage: async ({ log }) => { log("[native-setup] checking every file"); return { ok: true, version: "18.6-1" }; },
  });
  assert.equal(code, EXIT.OK);
  assert.match(lines[0], /checking every file \[\d+ s\]$/);
});
