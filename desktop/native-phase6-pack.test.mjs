// PSQL Phase 6 slice 2/2b: trimmed PostgreSQL set + manifest, install-time engine choice, installer wiring (source checks).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as NB from "./native-binaries.mjs";
import { readInstallEngine, engineForNewCompany } from "./install-engine.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "p6b-"));
const nsi = fs.readFileSync(new URL("./installer/sjmr-installer.nsi", import.meta.url), "utf8");

test("trimmed set: bin/lib/share + server licences only; no pgAdmin, docs, headers, StackBuilder", () => {
  assert.equal(NB.trimmedPath("pgsql/bin/postgres.exe"), "bin/postgres.exe");
  assert.equal(NB.trimmedPath("pgsql/lib/plpgsql.dll"), "lib/plpgsql.dll");
  assert.equal(NB.trimmedPath("pgsql/share/timezone/UTC"), "share/timezone/UTC");
  assert.equal(NB.trimmedPath("pgsql/server_license.txt"), "server_license.txt");
  for (const p of ["pgsql/pgAdmin 4/bin/pgAdmin4.exe", "pgsql/doc/x.html", "pgsql/include/libpq-fe.h", "pgsql/StackBuilder/bin/x.exe", "pgsql/pgAdmin_license.txt", "pgsql/bin/", "other/bin/x", "pgsql/bin/../../x"]) assert.equal(NB.trimmedPath(p), null, p);
  assert.match(NB.PG_ZIP_SHA256, /^[0-9a-f]{64}$/);
  assert.match(NB.VC_REDIST_SHA256, /^[0-9a-f]{64}$/);
});

function fakePg() {
  const dir = path.join(tmp(), "pgsql");
  for (const rel of [...NB.REQUIRED_BINARIES, "lib/libpq.dll", "share/postgres.bki"]) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), `bin ${rel}`); }
  return dir;
}

test("manifest: every file hashed; a changed, missing or extra program file is refused (never repaired)", () => {
  const dir = fakePg();
  const m = NB.writeManifest(dir);
  assert.equal(m.fileCount, NB.REQUIRED_BINARIES.length + 2);
  assert.equal(NB.verifyPgBinaries(dir).ok, true);
  fs.writeFileSync(path.join(dir, "bin", "postgres.exe"), "bin bin/postgres.exX");
  assert.deepEqual(NB.verifyPgBinaries(dir).changed, ["bin/postgres.exe"]);
  NB.writeManifest(dir);
  fs.rmSync(path.join(dir, "lib", "libpq.dll"));
  assert.deepEqual(NB.verifyPgBinaries(dir).missing, ["lib/libpq.dll"]);
  NB.writeManifest(dir);
  fs.writeFileSync(path.join(dir, "bin", "evil.dll"), "x");
  assert.deepEqual(NB.verifyPgBinaries(dir).extra, ["bin/evil.dll"]);
  fs.rmSync(path.join(dir, NB.MANIFEST_FILE));
  assert.equal(NB.verifyPgBinaries(dir).ok, false);
});

test("engine choice: no file = Standard; native chosen + PostgreSQL files = native for new companies (Owner 2026-10-31 22:24, overrides 30.1)", () => {
  const dir = tmp();
  const saved = process.env.SJMR_NATIVE_ENGINE; delete process.env.SJMR_NATIVE_ENGINE;
  try {
    assert.deepEqual(readInstallEngine(dir), { chosen: "pglite", preview: false, pgInstalled: false, pgPartial: false });
    fs.writeFileSync(path.join(dir, "database-engine.json"), '{"schema":1,"defaultEngine":"native","preview":true}');
    assert.equal(readInstallEngine(dir).chosen, "native");
    assert.equal(engineForNewCompany(dir), "pglite", "no PostgreSQL files");
    fs.mkdirSync(path.join(dir, "pgsql", "bin"), { recursive: true });
    fs.writeFileSync(path.join(dir, "pgsql", "bin", "postgres.exe"), "");
    // Seen on a real PC: ONE leftover file is not an install (new companies stay PGlite, the Move card is not offered)
    assert.equal(engineForNewCompany(dir), "pglite", "a lone postgres.exe is a leftover, not PostgreSQL");
    assert.deepEqual(readInstallEngine(dir), { chosen: "native", preview: true, pgInstalled: false, pgPartial: true });
    for (const rel of NB.REQUIRED_BINARIES) { fs.mkdirSync(path.dirname(path.join(dir, "pgsql", rel)), { recursive: true }); fs.writeFileSync(path.join(dir, "pgsql", rel), ""); }
    assert.equal(engineForNewCompany(dir), "native", "install choice decides; no flag needed");
    assert.equal(readInstallEngine(dir).pgPartial, false);
  } finally { if (saved !== undefined) process.env.SJMR_NATIVE_ENGINE = saved; }
});

test("installer: choice page after the data page, PostgreSQL is the default and recommended, guide text, no 'preview' shown", () => {
  assert.match(nsi, /Page custom DataPage DataPageLeave\r?\nPage custom DbFoundPage DbFoundPageLeave\r?\nPage custom EnginePage EnginePageLeave/);
  const page = nsi.slice(nsi.indexOf("Function EnginePage"), nsi.indexOf("Function EnginePageLeave"));
  assert.doesNotMatch(page, /\$Mode/);
  assert.match(page, /"PostgreSQL - recommended"/);
  assert.match(page, /\$\{NSD_CreateRadioButton\}[^\n]*"Standard \(PGlite\) - optional"/);
  assert.match(page, /ES_MULTILINE\}\|\$\{ES_READONLY\}[^\n]*\$\{ENGINE_GUIDE\}/, "scrolling read-only guide text");
  assert.match(page, /GlobalMemoryStatusEx[\s\S]*DriveSpace[\s\S]*This PC: \$3 GB RAM, \$5 GB free/);
  assert.match(page, /\$\{NSD_SetState\} \$RadioNative \$\{BST_CHECKED\}\s+nsDialogs::Show/);
  const guide = nsi.match(/!define ENGINE_GUIDE "([^\r\n]*)"/)[1].split("$\\r$\\n");
  for (const line of [
    "PostgreSQL - recommended for every business",
    "Good: a full database server; stays fast with large books; handles several office PCs working together; very robust and safe after a power cut.",
    "Drawbacks: installs a Windows service that always runs and uses more memory; needs administrator approval.",
    "Best for: every office, and the choice for growing books, many users or several companies.",
    "Recommended PC: 16 GB RAM recommended, 5 GB free disk plus room for books and safety copies; SSD recommended.",
    "Standard (PGlite) - optional",
    "Good: nothing extra to install, no admin rights needed, uses little memory.",
    "Drawbacks: slows down with a lot of data; best when one or a few people use the books at the same time; smaller limits (6 users, 5 companies).",
    "Best for: a very small shop on one PC, or a PC where administrator approval is not possible.",
    "Not sure? Keep PostgreSQL. You can choose Standard instead if administrator approval is not possible.",
  ]) assert.ok(guide.includes(line), line);
  // no user-visible 'preview' (quoted strings outside comments and the internal engine JSON flag)
  const visible = nsi.split(/\r?\n/).filter((l) => !/^\s*;/.test(l) && !/ENGINE_JSON_/.test(l)).flatMap((l) => l.match(/"[^"]*"/g) || []);
  assert.deepEqual(visible.filter((q) => /preview/i.test(q)), []);
});

test("installer: an update detects and keeps the existing engine; the choice page shows on a fresh install only", () => {
  const resolve = nsi.slice(nsi.indexOf("Function ResolveEngine"), nsi.indexOf("Function EnginePage"));
  assert.match(resolve, /StrCpy \$Engine "pglite"/);
  assert.match(resolve, /FileExists\} "\$INSTDIR\\installation-role\.json"[\s\S]*StrCpy \$EngineExisting "1"/);
  // Owner 2026-11-03: an existing database is looked for ONLY in the selected data folder; no service, no program file, no choice file counts
  assert.match(resolve, /Call DefaultDataDir[\s\S]*\$DataDir\\books\\native\\pg18\\PG_VERSION[\s\S]*StrCpy \$PgData "1"/);
  assert.doesNotMatch(resolve, /sc\.exe/, "the PostgreSQL service is not evidence of a database");
  assert.doesNotMatch(resolve, /FileOpen[\s\S]*database-engine\.json[\s\S]*StrCpy \$Engine "native"/, "the old choice file is not evidence of a database");
  for (const f of ["postgres", "initdb", "pg_ctl", "pg_dump", "pg_restore", "pg_controldata", "pg_amcheck", "psql"]) assert.match(resolve, new RegExp("pgsql\\\\bin\\\\" + f + "\\.exe"), f);
  assert.match(resolve, /StrCpy \$DbKeep "1"/);
  // on an existing install /ENGINE= (silent) never starts anything unless PostgreSQL books and complete files are there
  assert.match(resolve, /\$\{Silent\}\s+\$\{AndIf\} \$OptEngine == "native"\s+\$\{AndIf\} \$PgData == "1"\s+\$\{AndIf\} \$PgFilesOk == "1"/);
  assert.ok(resolve.indexOf('${If} $EngineExisting == "1"\n  ${OrIf} $PgData == "1"') < resolve.indexOf("StrCpy $Engine $OptEngine"));
  const page = nsi.slice(nsi.indexOf("Function EnginePage"), nsi.indexOf("Function EnginePageLeave"));
  assert.match(page, /Call ResolveEngine\s+\$\{If\} \$EngineExisting == "1"\s+\$\{OrIf\} \$PgData == "1"\s+Abort/);
  const sec = nsi.slice(nsi.indexOf('Section "SJMR Accounting" SecMain'));
  assert.ok(sec.indexOf("Call ResolveEngine") < sec.indexOf('Phase 30 "Copying program files"'), "detected before files are copied");
});

test("installer: PostgreSQL files and vc_redist only when Server + PostgreSQL; Standard removes program files only", () => {
  const sec = nsi.slice(nsi.indexOf('Section "SJMR Accounting" SecMain'), nsi.indexOf("SectionEnd", nsi.indexOf('Section "SJMR Accounting" SecMain')));
  assert.match(sec, /\$\{If\} \$Engine == "native"[\s\S]*Call InstallNativeAddon/);
  // Owner 2026-11-03: Standard no longer removes PostgreSQL files by itself (nothing is deleted without asking)
  assert.doesNotMatch(sec, /RMDir \/r "\$INSTDIR\\pgsql"\n\s+\$\{EndIf\}\n\s+Call WriteEngineChoice/);
  assert.doesNotMatch(sec, /RMDir \/r "\$INSTDIR\\books|RMDir \/r "\$DataDir/);
  const addon = nsi.slice(nsi.indexOf("Function InstallNativeAddon"), nsi.indexOf("Function WriteEngineChoice"));
  assert.match(addon, /!include "\$\{PG_PLAN\}"/);
  assert.doesNotMatch(nsi, /File \/r/);
  const vc = nsi.slice(nsi.indexOf("Function InstallVcRedist"), nsi.indexOf("Function InstallNativeAddon"));
  assert.ok(vc.indexOf('SetOutPath "$PLUGINSDIR"') < vc.indexOf("ExecWait"), "explicit working folder before running vc_redist");
  assert.match(vc, /\/install \/quiet \/norestart \/log/);
  assert.match(vc, /1638[\s\S]*3010/);
  assert.match(nsi, /\/ENGINE=/);
});

test("pack: native add-on prepared from pinned files, passed to makensis, pg driver packed and load-proved", () => {
  const pack = fs.readFileSync(new URL("../scripts/pack-windows.mjs", import.meta.url), "utf8");
  assert.match(pack, /copyNpmTree\("pg"\)/);
  assert.match(pack, /provePg/);
  assert.match(pack, /-DPG_SOURCE=/);
  assert.match(pack, /-DVC_REDIST=/);
  assert.match(pack, /-DPG_PLAN=/);
  const native = fs.readFileSync(new URL("../scripts/pack-native.mjs", import.meta.url), "utf8");
  assert.match(native, /does not match the pinned/);
  assert.match(native, /verifyPgBinaries/);
});
