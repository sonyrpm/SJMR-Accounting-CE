// The elevated half of "Update PostgreSQL" (Owner 2026-11-03). Runs from native-cluster-cli.mjs as
//   update-package --zip <package file> --hash <sha256> --root <data folder> --install <install folder> [--user DOMAIN\name]
// A newer package of the SAME major version (18.6 -> 18.7: the data folders stay as they are, no dump / restore) replaces the program
// files in <install>\pgsql. The old files are kept next to them until the new ones have started the database again; any failure puts the old
// files back and starts the old version. The books and the database folders are never written by this step.
//   1. the file must have exactly the SHA-256 the licence server announced, 2. unpacked and checked against its own manifest (like a new install),
//   3. it must be NEWER than the installed set and of the same major version, 4. Visual C++ runtime, 5. database service stopped,
//   6. pgsql -> pgsql-previous, new files -> pgsql, 7. the same setup an install runs (permissions, service, start), 8. old files removed.
import fs from "node:fs";
import path from "node:path";
import * as NB from "./native-binaries.mjs";
import { PACKAGE_INFO_NAME, defaultExtract, defaultRunVc } from "./native-package-install.mjs";

const VC_OK_CODES = new Set([0, 1638, 3010]);
const tidy = (s) => String(s ?? "").replace(/password[^\s]*\s*\S*/gi, "[hidden]").replace(/\s+/g, " ").trim().slice(0, 300);

/** "18.6-1" -> { major: 18, minor: 6, build: 1 }; anything else -> null. */
export function parsePgVersion(v) {
  const m = /^(\d{1,3})\.(\d{1,3})(?:-(\d{1,3}))?$/.exec(String(v ?? "").trim());
  return m ? { major: Number(m[1]), minor: Number(m[2]), build: m[3] === undefined ? 0 : Number(m[3]) } : null;
}

/** { ok: true } when `candidate` is a newer package of the same major version than `installed`; else { ok: false, reason } in plain words. */
export function isNewerPackage(installed, candidate) {
  const a = parsePgVersion(installed); const b = parsePgVersion(candidate);
  if (!a) return { ok: false, reason: "The installed PostgreSQL version could not be read." };
  if (!b) return { ok: false, reason: "The version of the new package could not be read." };
  if (a.major !== b.major) return { ok: false, reason: `This package is PostgreSQL ${b.major}; the installed one is ${a.major}. A new major version needs the data moved by the developer, so it is not installed here.` };
  if (b.minor > a.minor || (b.minor === a.minor && b.build > a.build)) return { ok: true };
  return { ok: false, reason: `This package (${candidate}) is not newer than the installed PostgreSQL (${installed}).` };
}

/** The version recorded in the installed file list ("" when there is none). */
export function installedPgVersion(installDir) {
  try { return String(JSON.parse(fs.readFileSync(path.join(installDir, "pgsql", NB.MANIFEST_FILE), "utf8")).version || ""); } catch { return ""; }
}

/**
 * @param {object} o
 * @param {(m:string)=>void} [o.log]
 * @param {() => Promise<{ok:boolean,error?:string}>} o.stopService stops the database service and waits until it is stopped
 * @param {() => Promise<{ok:boolean,error?:string}>} o.startService starts the (old) database service and waits until it runs (used to go back)
 * @param {() => Promise<{ok:boolean,error?:string}>} o.waitRunning waits until the database service runs (after the setup started the new one)
 * @returns {Promise<{ok:true, version:string, from:string} | {ok:false, step:string, error:string, restored?:boolean}>}
 */
export async function updatePackageFromZip({ zip, sha256, installDir, root, user = "", log = () => {}, extract = defaultExtract, runVc = defaultRunVc, setup, stopService, startService, waitRunning, platform = process.platform, port }) {
  const say = (m) => log(`[native-setup] ${m}`);
  let step = "arguments";
  const fail = (error, extra = {}) => ({ ok: false, step, error: tidy(error), ...extra });
  if (!zip || !fs.existsSync(zip) || !fs.statSync(zip).isFile()) return fail("The package file was not found.");
  if (!/^[0-9a-f]{64}$/i.test(String(sha256 || ""))) return fail("The expected SHA-256 of the package is missing.");
  const pgDir = path.join(installDir, "pgsql");
  const previous = path.join(installDir, "pgsql-previous");
  const stage = path.join(installDir, "pgsql-incoming");
  const cleanStage = () => { try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* best effort */ } };
  step = "installed";
  const from = installedPgVersion(installDir);
  if (!from || !(fs.existsSync(path.join(pgDir, "bin", "postgres.exe")) || fs.existsSync(path.join(pgDir, "bin", "postgres")))) return fail("PostgreSQL is not set up on this PC, so there is nothing to update.");
  if (fs.existsSync(previous)) return fail("An earlier update left the folder pgsql-previous here. Ask the developer before updating again; your books are not affected.");
  step = "hash";
  say("checking the package file");
  if (NB.sha256File(zip) !== String(sha256).toLowerCase()) return fail("The package file does not match its SHA-256. It was not used.");
  let info;
  try {
    step = "extract";
    cleanStage();
    fs.mkdirSync(stage, { recursive: true });
    const ex = await extract(zip, stage);
    if (!ex.ok) { cleanStage(); return fail(`The package could not be unpacked. ${ex.out || ""}`); }
    step = "verify";
    say("checking every file");
    try { info = JSON.parse(fs.readFileSync(path.join(stage, PACKAGE_INFO_NAME), "utf8")); } catch { cleanStage(); return fail("The package has no readable info file."); }
    if (!info || info.format !== 1 || !info.pgVersion || !info.vcRedist || !/^[0-9a-f]{64}$/i.test(String(info.vcRedist.sha256 || ""))) { cleanStage(); return fail("The package info file is not valid."); }
    const staged = path.join(stage, "pgsql");
    const check = NB.verifyPgBinaries(staged);
    if (!check.ok) { cleanStage(); return fail(check.error || "The PostgreSQL files in the package are damaged."); }
    if (check.version !== info.pgVersion) { cleanStage(); return fail("The PostgreSQL version in the package does not match its info file."); }
    step = "version";
    const newer = isNewerPackage(from, info.pgVersion);
    if (!newer.ok) { cleanStage(); return fail(newer.reason); }
    const vcFile = path.join(stage, NB.VC_REDIST_NAME);
    if (!fs.existsSync(vcFile) || NB.sha256File(vcFile) !== String(info.vcRedist.sha256).toLowerCase()) { cleanStage(); return fail("The Microsoft runtime file in the package is missing or changed."); }
    step = "runtime";
    if (platform === "win32") {
      say("installing the Microsoft Visual C++ runtime");
      const vc = await runVc(vcFile);
      if (!VC_OK_CODES.has(vc.code)) { cleanStage(); return fail(`The Microsoft Visual C++ runtime could not be installed (code ${vc.code}). PostgreSQL was not updated.`); }
    }
  } catch (err) {
    cleanStage();
    return fail(err && err.message ? err.message : "The package could not be checked.");
  }

  // From here the running database is touched. Everything that goes wrong puts the old files back.
  step = "stop";
  say("stopping the database service");
  const stopped = await stopService();
  if (!stopped.ok) { cleanStage(); await startService().catch(() => undefined); return fail(stopped.error || "The database service did not stop in time. PostgreSQL was not updated.", { restored: true }); }
  const goBack = async (why) => {
    say("going back to the previous PostgreSQL files");
    try { await stopService(); } catch { /* it may already be stopped */ }
    try { fs.rmSync(pgDir, { recursive: true, force: true }); } catch { /* the rename below reports it */ }
    let restored = false;
    try { fs.renameSync(previous, pgDir); restored = true; } catch { /* reported below */ }
    cleanStage();
    let started = false;
    if (restored) { try { started = (await startService()).ok === true; } catch { started = false; } }
    // The outcome comes first: the messages are cut at 300 characters, and a long reason must not hide what happened to the database.
    return fail(restored
      ? `The previous PostgreSQL was put back${started ? " and started" : ", but the database service did not start again: restart the PC, or start the service SJMR-PostgreSQL in Windows Services"}. Your books were not changed. Reason: ${tidy(why)}`
      : `The previous PostgreSQL files are in the folder pgsql-previous next to the program: ask the developer before doing anything. Your books were not changed. Reason: ${tidy(why)}`, { restored });
  };
  try {
    step = "files";
    try { fs.renameSync(pgDir, previous); } catch (err) { cleanStage(); await startService().catch(() => undefined); return fail(`The PostgreSQL files are in use and could not be replaced (${err && err.code ? err.code : "error"}). PostgreSQL was not updated.`, { restored: true }); }
    try { fs.renameSync(path.join(stage, "pgsql"), pgDir); } catch (err) { return await goBack(`The new files could not be put in place (${err && err.code ? err.code : "error"}).`); }
    cleanStage();
    step = "cluster";
    say("setting up the PostgreSQL database service");
    const res = await setup({ root, installDir, bin: path.join(pgDir, "bin"), port, user, platform, log });
    if (!res.ok) { step = res.step || "cluster"; return await goBack(res.error || "The updated PostgreSQL did not start."); }
    step = "start";
    say("waiting for the updated database to run");
    const up = await waitRunning();
    if (!up.ok) return await goBack(up.error || "The updated PostgreSQL did not start in time.");
    step = "verify-installed";
    const after = NB.verifyPgBinaries(pgDir);
    if (!after.ok) { step = "verify"; return await goBack("The new PostgreSQL files did not pass their check after the copy."); }
  } catch (err) {
    return await goBack(err && err.message ? err.message : "The update failed.");
  }
  try { fs.rmSync(previous, { recursive: true, force: true }); } catch { /* the next update says so */ }
  say(`PostgreSQL updated from ${from} to ${info.pgVersion}`);
  return { ok: true, version: String(info.pgVersion), from };
}
