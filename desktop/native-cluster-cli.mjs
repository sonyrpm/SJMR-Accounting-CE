// PSQL Phase 6 slice 3: command line for the installer (elevated) and the app's "Add PostgreSQL" (elevated via UAC).
//   node native-cluster-cli.mjs setup  --root <data folder> --install <install folder> [--user DOMAIN\name] [--port 54318]
//   node native-cluster-cli.mjs acl    --root <data folder> --install <install folder> [--user DOMAIN\name]
//     (Developer only, run elevated: a company that saved nothing in PostgreSQL yet goes back to its PGlite books)
//   node native-cluster-cli.mjs create-db --root <data folder> --install <install folder> --company-dir <folder> --company <id>
//     (new company on PostgreSQL, run elevated by the app; reads maint.pass, creates the database, writes storage.json)
//   node native-cluster-cli.mjs install-package --zip <package file> --hash <sha256> --root <data> --install <install> [--user DOMAIN\\name]
//     (run elevated by Database engine > Download and set up PostgreSQL: checks, unpacks and sets up the PostgreSQL package)
//   node native-cluster-cli.mjs update-package --zip <package file> --hash <sha256> --root <data> --install <install> [--result <json>] [--user DOMAIN\\name]
//     (run elevated by Database engine > Update PostgreSQL: a newer package of the same major version replaces the program files; the old ones come back on any failure)
//   node native-cluster-cli.mjs restart-service --root <data folder> --install <install folder>
//     (run elevated by the start-up message: stops and starts the SJMR-PostgreSQL service, waits until it runs)
//   node native-cluster-cli.mjs test-copy --root <data> --install <install> --company-dir <folder> --company <id> --name <file> --result <json>
//   node native-cluster-cli.mjs restore-copy --root <data> --install <install> --company-dir <folder> --company <id> --name <file> --result <json>
//     (Developer screen only. Run elevated. Reads maint.pass. Writes the result file. Never prints a password.)
// Exit codes: 0 ok, 20 setup failed (step + reason printed), 21 bad arguments, 22 PostgreSQL files missing, 23 another installation owns the service.
// Output lines start with [native-setup]; no password is ever printed.
import fs from "node:fs";
import path from "node:path";
import { setupNativeCluster, aclPlan, nativeLayout, hardenProgramFiles } from "./native-cluster-setup.mjs";
import { DEFAULT_PORT } from "./native-cluster-config.mjs";
import { currentWindowsUser } from "./books-lock.mjs";
import { execFile } from "node:child_process";
import { createNativeCompany } from "./native-company-db.mjs";
import { performNativeMaintenance } from "./native-maintenance.mjs";
import { restartPgService, runSc, stopPgService, waitPgRunning } from "./native-service-restart.mjs";
import { installPackageFromZip } from "./native-package-install.mjs";
import { updatePackageFromZip } from "./native-package-update.mjs";
import { appendCliLog } from "./native-cli-log.mjs";

export const EXIT = { OK: 0, FAILED: 20, ARGS: 21, NO_FILES: 22, OTHER_SERVICE: 23 };

/** Windows quoting: a path ending in a backslash before its closing quote ("C:\\x\\") arrives with a stray quote. */
export function cleanPath(v) { return String(v ?? "").trim().replace(/"+$/, "").replace(/[\\/]+$/, ""); }

/** Returns { ok: true, ... } or { ok: false, bad } naming the bad argument (paths and names only; never secrets). */
export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (!["setup", "acl", "protect", "create-db", "test-copy", "restore-copy", "restart-service", "install-package", "update-package"].includes(cmd)) return { ok: false, bad: `command "${String(cmd ?? "")}" (expected setup, acl, protect, create-db, test-copy, restore-copy, restart-service, install-package, update-package)` };
  const o = { ok: true, cmd };
  for (let i = 0; i < rest.length; i += 2) {
    const k = rest[i]; const v = rest[i + 1];
    if (!/^--(root|install|user|port|company-dir|company|name|result|zip|hash|take-service)$/.test(k || "")) return { ok: false, bad: `unknown option "${String(k).slice(0, 80)}" at position ${i + 2}` };
    if (v == null) return { ok: false, bad: `${k} has no value` };
    o[k === "--company-dir" ? "companyDir" : k.slice(2)] = k === "--root" || k === "--install" || k === "--company-dir" || k === "--result" || k === "--zip" ? cleanPath(v) : String(v).trim();
  }
  if (!o.root) return { ok: false, bad: "--root (data folder) is missing or empty" };
  if (!o.install) return { ok: false, bad: "--install (install folder) is missing or empty" };
  if ((cmd === "create-db" || cmd === "test-copy" || cmd === "restore-copy") && !o.companyDir) return { ok: false, bad: "--company-dir is missing or empty" };
  if ((cmd === "create-db" || cmd === "test-copy" || cmd === "restore-copy") && !/^[A-Za-z0-9_-]{1,64}$/.test(o.company || "")) return { ok: false, bad: "--company is missing or not valid" };
  if ((cmd === "install-package" || cmd === "update-package") && !o.zip) return { ok: false, bad: "--zip is missing or empty" };
  if ((cmd === "install-package" || cmd === "update-package") && !/^[0-9a-fA-F]{64}$/.test(o.hash || "")) return { ok: false, bad: "--hash is missing or not a SHA-256" };
  if ((cmd === "test-copy" || cmd === "restore-copy") && !o.name) return { ok: false, bad: "--name is missing or empty" };
  if ((cmd === "test-copy" || cmd === "restore-copy") && !o.result) return { ok: false, bad: "--result is missing or empty" };
  o.takeService = String(o["take-service"] || "").toLowerCase() === "yes";
  o.port = o.port ? Number(o.port) : DEFAULT_PORT;
  if (!Number.isInteger(o.port) || o.port < 1024 || o.port > 65535) return { ok: false, bad: `--port "${o.port}" is not valid` };
  return o;
}

const icacls = (args) => new Promise((resolve) => execFile("icacls", args, { windowsHide: true }, (e, so, se) => resolve({ ok: !e, out: String(so) + String(se) })));

export async function main(argv, { log = (l) => console.log(l), setup = setupNativeCluster, platform = process.platform, createDb = createNativeCompany, restart = (opts) => restartPgService({ run: runSc, ...opts }) , installPackage = installPackageFromZip, updatePackage = updatePackageFromZip, svc = { stop: () => stopPgService({ run: runSc }), start: () => restartPgService({ run: runSc }), wait: () => waitPgRunning({ run: runSc }) }} = {}) {
  const o = parseArgs(argv);
  if (!o.ok) { log(`[native-setup] bad arguments: ${o.bad} (got ${argv.length} arguments)`); return EXIT.ARGS; }
  // The same lines also go to books\native\cli.log (only where that folder exists): the elevated window is hidden, and the program reads the reason from there.
  { const toConsole = log; const create = o.cmd === "install-package"; appendCliLog(o.root, `--- ${o.cmd} ---`, { create }); log = (l) => { toConsole(l); appendCliLog(o.root, l, { create }); }; }
  if (o.cmd === "test-copy" || o.cmd === "restore-copy") {
    try {
      const r = await performNativeMaintenance({ cmd: o.cmd, root: o.root, installDir: o.install, companyDir: o.companyDir, companyId: o.company, name: o.name, resultFile: o.result });
      log(`[native-setup] ${r.ok ? "OK" : "FAILED"} ${o.cmd} ${String(r.error || r.note || "").replace(/password[^\s]*\s*\S*/gi, "[hidden]").slice(0, 200)}`);
      return r.ok ? EXIT.OK : EXIT.FAILED;
    } catch (err) { log(`[native-setup] FAILED step=${o.cmd} ${String(err && err.message).replace(/password[^\s]*\s*\S*/gi, "[hidden]").slice(0, 200)}`); return EXIT.FAILED; }
  }
  if (o.cmd === "install-package") {
    // Option B: the PostgreSQL package (downloaded or picked by the administrator) is checked, unpacked and set up. Run elevated.
    const user = o.user || currentWindowsUser();
    const t0 = Date.now(); // seconds since the start are added to every line, so a slow step shows in the log
    try {
      const r = await installPackage({ zip: o.zip, sha256: o.hash, installDir: o.install, root: o.root, user, log: (m) => log(`${String(m).slice(0, 300)} [${Math.round((Date.now() - t0) / 1000)} s]`), setup, platform, port: o.port, takeService: o.takeService });
      if (!r.ok) { log(`[native-setup] FAILED step=${r.step} ${String(r.error).slice(0, 300)}`); return r.step === "installed" ? EXIT.FAILED : EXIT.FAILED; }
      log(`[native-setup] OK install-package ${r.version}`);
      return EXIT.OK;
    } catch (err) { log(`[native-setup] FAILED step=install-package ${String(err && err.message).replace(/password[^\s]*\s*\S*/gi, "[hidden]").slice(0, 200)}`); return EXIT.FAILED; }
  }
  if (o.cmd === "update-package") {
    // A newer package of the same PostgreSQL major version replaces the program files; the old files come back on any failure. Run elevated.
    const user = o.user || currentWindowsUser();
    const t0 = Date.now();
    try {
      const r = await updatePackage({ zip: o.zip, sha256: o.hash, installDir: o.install, root: o.root, user, log: (m) => log(`${String(m).slice(0, 300)} [${Math.round((Date.now() - t0) / 1000)} s]`), setup, stopService: svc.stop, startService: svc.start, waitRunning: svc.wait, platform, port: o.port });
      if (o.result) { try { fs.writeFileSync(o.result, JSON.stringify(r.ok ? { ok: true, from: r.from, version: r.version } : { ok: false, step: r.step, error: String(r.error).slice(0, 300), restored: r.restored === true })); } catch { /* the app judges by the exit code */ } }
      if (!r.ok) { log(`[native-setup] FAILED step=${r.step} ${String(r.error).slice(0, 300)}`); return EXIT.FAILED; }
      log(`[native-setup] OK update-package ${r.from} -> ${r.version}`);
      return EXIT.OK;
    } catch (err) { log(`[native-setup] FAILED step=update-package ${String(err && err.message).replace(/password[^\s]*\s*\S*/gi, "[hidden]").slice(0, 200)}`); return EXIT.FAILED; }
  }
  if (o.cmd === "restart-service") {
    // Open item 53: the "Restart database service" button of the start-up message (run elevated; only the fixed service name is used)
    try {
      const r = await restart({ log: (m) => log(`[native-setup] ${String(m).slice(0, 200)}`) });
      if (!r.ok) { log(`[native-setup] FAILED step=${r.step} ${String(r.error).slice(0, 300)}`); return EXIT.FAILED; }
      log("[native-setup] OK restart-service");
      return EXIT.OK;
    } catch (err) { log(`[native-setup] FAILED step=restart-service ${String(err && err.message).slice(0, 200)}`); return EXIT.FAILED; }
  }
  if (o.cmd === "create-db") {
    try {
      const r = await createDb({ root: o.root, companyDir: o.companyDir, companyId: o.company });
      log(`[native-setup] OK create-db ${r.already ? "already" : r.reused ? "reused" : "created"} ${r.database}`);
      return EXIT.OK;
    } catch (err) { log(`[native-setup] FAILED step=create-db ${String(err && err.message).replace(/password[^\s]*\s*\S*/gi, "[hidden]").slice(0, 200)}`); return EXIT.FAILED; }
  }
  if (o.cmd === "protect") {
    // After an update that replaced program files: put their read-only protection back. Permissions only; nothing is started or changed in the database.
    const bin = path.join(o.install, "pgsql", "bin");
    const say = (m) => log(`[native-setup] ${m}`);
    const problem = await hardenProgramFiles(o.install, bin, (_c, args) => icacls(args), say);
    if (problem) { log(`[native-setup] FAILED step=protect ${String(problem).slice(0, 300)}`); return EXIT.FAILED; }
    log("[native-setup] OK protect"); return EXIT.OK;
  }
  const user = o.user || currentWindowsUser();
  if (o.cmd === "acl") {
    for (const a of aclPlan(nativeLayout(o.root, o.install), user)) {
      if (!fs.existsSync(a[0])) continue;
      const r = await icacls(a);
      if (!r.ok) { log(`[native-setup] FAILED step=acl ${r.out.trim().slice(0, 200)}`); return EXIT.FAILED; }
    }
    log("[native-setup] ACL applied"); return EXIT.OK;
  }
  const bin = path.join(o.install, "pgsql", "bin");
  if (!fs.existsSync(path.join(bin, platform === "win32" ? "initdb.exe" : "initdb"))) { log("[native-setup] FAILED step=files PostgreSQL files are missing"); return EXIT.NO_FILES; }
  const res = await setup({ root: o.root, installDir: o.install, bin, port: o.port, user, platform, log, takeService: o.takeService });
  if (!res.ok) { log(`[native-setup] FAILED step=${res.step} ${res.error}`); return res.code === "SERVICE_OTHER_FOLDER" ? EXIT.OTHER_SERVICE : EXIT.FAILED; }
  log(`[native-setup] OK ${res.attached ? "attached" : "created"} port=${res.port}${res.clusterId ? ` clusterId=${res.clusterId}` : ""}`);
  return EXIT.OK;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("native-cluster-cli.mjs")) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (err) => { console.log(`[native-setup] FAILED step=crash ${String(err && err.message).slice(0, 200)}`); process.exit(EXIT.FAILED); });
}
