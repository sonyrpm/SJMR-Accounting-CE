// The elevated half of "Download and set up PostgreSQL" (option B, Owner 2026-11-03). Runs from native-cluster-cli.mjs as
//   install-package --zip <package file> --sha256 <hash> --root <data folder> --install <install folder> [--user DOMAIN\name]
// 1. the package file must have exactly the SHA-256 the licence server announced (or the one the administrator typed),
// 2. it is extracted into a staging folder inside the install folder, every file is checked against the manifest inside it,
// 3. the Visual C++ runtime in it is checked against the hash in its info file and installed (exit 0, 1638 and 3010 are fine),
// 4. the files move to <install>\pgsql, the cluster is created (the same setup the installer runs), database-engine.json says native.
// Any failure removes what this run added and changes nothing else; the books are never touched. Passwords never appear here.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as NB from "./native-binaries.mjs";
import { ENGINE_FILE } from "./install-engine.mjs";
import { NATIVE_ENGINE_JSON } from "./native-add.mjs";

export const PACKAGE_INFO_NAME = "sjmr-pg-package.json";
const VC_OK_CODES = new Set([0, 1638, 3010]);

const tidy = (s) => String(s ?? "").replace(/password[^\s]*\s*\S*/gi, "[hidden]").replace(/\s+/g, " ").trim().slice(0, 300);

/** Windows PowerShell extracts the zip; tests inject their own. */
export function defaultExtract(zip, dest) {
  return new Promise((resolve) => {
    if (process.platform !== "win32") {
      execFile("python3", ["-m", "zipfile", "-e", zip, dest], { timeout: 600000 }, (e, so, se) => resolve({ ok: !e, out: String(so) + String(se) }));
      return;
    }
    // Fix 457: the PowerShell Expand Archive command stopped working on some Windows images ("Cannot find an overload for ExtractToDirectory and the
    // argument count: 3"). The two-argument .NET call exists on every .NET Framework 4.5+; tar.exe (Windows 10 1803+) is the fallback.
    const q = (v) => v.replace(/'/g, "''");
    const ps = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${q(zip)}', '${q(dest)}')`;
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps], { windowsHide: true, timeout: 900000 }, (e, so, se) => {
      if (!e) { resolve({ ok: true, out: String(so) + String(se) }); return; }
      const first = String(so) + String(se);
      try { fs.mkdirSync(dest, { recursive: true }); } catch { /* tar reports it */ }
      execFile("tar.exe", ["-xf", zip, "-C", dest], { windowsHide: true, timeout: 900000 }, (e2, so2, se2) => resolve({ ok: !e2, out: e2 ? `${first} | tar: ${String(so2) + String(se2)}` : String(so2) + String(se2) }));
    });
  });
}

export function defaultRunVc(file) {
  return new Promise((resolve) => {
    execFile(file, ["/install", "/quiet", "/norestart"], { windowsHide: true, timeout: 900000 }, (e) => resolve({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0 }));
  });
}

/**
 * @returns {Promise<{ok:true, version:string, attached?:boolean} | {ok:false, step:string, error:string}>}
 */
export async function installPackageFromZip({ zip, sha256, installDir, root, user = "", log = () => {}, extract = defaultExtract, runVc = defaultRunVc, setup, platform = process.platform, port, takeService = false }) {
  const say = (m) => log(`[native-setup] ${m}`);
  let step = "arguments";
  const fail = (error) => ({ ok: false, step, error: tidy(error) });
  if (!zip || !fs.existsSync(zip) || !fs.statSync(zip).isFile()) return fail("The package file was not found.");
  if (!/^[0-9a-f]{64}$/i.test(String(sha256 || ""))) return fail("The expected SHA-256 of the package is missing.");
  const pgDir = path.join(installDir, "pgsql");
  const stage = path.join(installDir, "pgsql-incoming");
  const cleanStage = () => { try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* best effort */ } };
  // Pre-merge review finding 7 (2026-11-04): an old, incomplete pgsql folder is only DECIDED about here. It is set aside right before the new
  // files go in (after the package was checked), and put back if the setup then fails, so a rejected package leaves the folder where it was.
  let leftoverAside = null;
  const hadLeftover = fs.existsSync(path.join(pgDir, "bin", "postgres.exe")) || fs.existsSync(path.join(pgDir, "bin", "postgres"));
  if (hadLeftover) {
    step = "installed";
    // A complete, unchanged set is an install (refused). Anything else is the leftover of an earlier test or preview (a test PC 2026-11-04: only
    // postgres.exe was left): it is SET ASIDE as pgsql-leftover-<time>, never deleted, and the package goes in.
    if (NB.verifyPgBinaries(pgDir, { full: false }).ok) return fail("PostgreSQL files are already installed on this PC.");
  }
  step = "hash";
  say("checking the package file");
  const got = NB.sha256File(zip);
  if (got !== String(sha256).toLowerCase()) return fail("The package file does not match its SHA-256. It was not used.");
  try {
    step = "extract";
    cleanStage();
    fs.mkdirSync(stage, { recursive: true });
    const ex = await extract(zip, stage);
    if (!ex.ok) { cleanStage(); return fail(`The package could not be unpacked. ${ex.out || ""}`); }
    step = "verify";
    say("checking every file");
    let info;
    try { info = JSON.parse(fs.readFileSync(path.join(stage, PACKAGE_INFO_NAME), "utf8")); } catch { cleanStage(); return fail("The package has no readable info file."); }
    if (!info || info.format !== 1 || !info.pgVersion || !info.vcRedist || !/^[0-9a-f]{64}$/i.test(String(info.vcRedist.sha256 || ""))) { cleanStage(); return fail("The package info file is not valid."); }
    const staged = path.join(stage, "pgsql");
    const check = NB.verifyPgBinaries(staged);
    if (!check.ok) { cleanStage(); return fail(check.error || "The PostgreSQL files in the package are damaged."); }
    if (check.version !== info.pgVersion) { cleanStage(); return fail("The PostgreSQL version in the package does not match its info file."); }
    const vcFile = path.join(stage, NB.VC_REDIST_NAME);
    if (!fs.existsSync(vcFile) || NB.sha256File(vcFile) !== String(info.vcRedist.sha256).toLowerCase()) { cleanStage(); return fail("The Microsoft runtime file in the package is missing or changed."); }
    step = "runtime";
    if (platform === "win32") {
      say("installing the Microsoft Visual C++ runtime");
      const vc = await runVc(vcFile);
      if (!VC_OK_CODES.has(vc.code)) { cleanStage(); return fail(`The Microsoft Visual C++ runtime could not be installed (code ${vc.code}). PostgreSQL was not set up.`); }
    }
    step = "files";
    if (hadLeftover) {
      const aside = path.join(installDir, `pgsql-leftover-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}`);
      try { fs.renameSync(pgDir, aside); } catch (err) { cleanStage(); return fail(`Old, incomplete PostgreSQL files are in ${pgDir} and could not be set aside (${err && err.code ? err.code : "error"}). Close SJMR Accounting and try again. Nothing was changed.`); }
      leftoverAside = aside;
      log(`[native-setup] old incomplete PostgreSQL files were set aside as ${path.basename(aside)}`);
    }
    fs.renameSync(staged, pgDir);
    cleanStage();
    step = "cluster";
    say("setting up the PostgreSQL database service");
    const res = await setup({ root, installDir, bin: path.join(pgDir, "bin"), port, user, platform, log, takeService });
    if (!res.ok) {
      step = res.step || "cluster";
      try { fs.rmSync(pgDir, { recursive: true, force: true }); } catch { /* the next try finds no files and starts clean */ }
      if (leftoverAside) { try { fs.renameSync(leftoverAside, pgDir); } catch { /* it stays where it was set aside; the next install finds it there */ } }
      return fail(res.error || "The PostgreSQL setup failed.");
    }
    step = "engine";
    fs.writeFileSync(path.join(installDir, ENGINE_FILE), NATIVE_ENGINE_JSON);
    return { ok: true, version: String(info.pgVersion), attached: Boolean(res.attached) };
  } catch (err) {
    cleanStage();
    if (step === "cluster" || step === "engine") { try { fs.rmSync(pgDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    if (leftoverAside && !fs.existsSync(pgDir)) { try { fs.renameSync(leftoverAside, pgDir); } catch { /* it stays where it was set aside */ } }
    return fail(err && err.message ? err.message : "The package could not be installed.");
  }
}
