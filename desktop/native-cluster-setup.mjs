// PSQL Phase 6 slice 3: native cluster setup (run elevated by the installer / "add PostgreSQL" in the app).
// Steps: layout check -> initdb (UTF8, locale C, scram) -> postgresql.conf + pg_hba (loopback) -> roles sjmr_app/sjmr_maint
// -> app.pass/maint.pass + cluster.json (with clusterId) -> ACLs (Windows) -> service (Windows, delayed auto-start).
// Passwords: generated here, never logged, never on a command line; roles get a SCRAM verifier, so no plain password
// reaches the server either. The postgres superuser password is random and thrown away after setup.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import os from "node:os";
import { nativeDir, writeNativeConnection, DEFAULT_PORT, RUNTIME_USER, NativeConfigError } from "./native-cluster-config.mjs";

export const MAINT_USER = "sjmr_maint";
export const MAINT_PASS_FILE = "maint.pass";
export const SERVICE_NAME = "SJMR-PostgreSQL";
export const SERVICE_ACCOUNT = "NT AUTHORITY\\NetworkService";
const ADMINS = "*S-1-5-32-544";
const SYSTEM = "*S-1-5-18";
const NETWORK_SERVICE = "*S-1-5-20";

const inside = (child, parent) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** OPEN_ITEMS 33: cluster data must be under <root>\books (or the data folder when it is outside the install folder). */
export function nativeLayout(root, installDir) {
  const dir = nativeDir(root);
  const pgData = path.join(dir, "pg18");
  const books = path.join(root, "books");
  const okBooks = inside(pgData, books);
  const okData = inside(pgData, root) && !(installDir && inside(root, installDir));
  if (!okBooks && !okData) throw new NativeConfigError("The database folder must be inside the books folder.", "NATIVE_LAYOUT");
  if (installDir && inside(pgData, installDir) && !inside(pgData, path.join(installDir, "books")) && !okBooks)
    throw new NativeConfigError("The database folder would be removed by uninstall.", "NATIVE_LAYOUT");
  return { dir, pgData, logFile: path.join(dir, "postgres.log") };
}

export function generatePassword() { return crypto.randomBytes(32).toString("base64url"); } // 43 chars

/** SCRAM-SHA-256 verifier (RFC 7677 / PostgreSQL format) so the plain password never goes to the server. */
export function scramVerifier(password, { salt = crypto.randomBytes(16), iterations = 4096 } = {}) {
  const salted = crypto.pbkdf2Sync(String(password).normalize("NFKC"), salt, iterations, 32, "sha256");
  const clientKey = crypto.createHmac("sha256", salted).update("Client Key").digest();
  const storedKey = crypto.createHash("sha256").update(clientKey).digest();
  const serverKey = crypto.createHmac("sha256", salted).update("Server Key").digest();
  return `SCRAM-SHA-256$${iterations}:${salt.toString("base64")}$${storedKey.toString("base64")}:${serverKey.toString("base64")}`;
}

export function initdbArgs(pgData, pwFile) {
  return ["-D", pgData, "-U", "postgres", "--pwfile", pwFile, "--auth-local=scram-sha-256", "--auth-host=scram-sha-256",
    "--encoding=UTF8", "--locale=C", "--no-instructions"];
}

export function postgresConf({ port = DEFAULT_PORT, platform = process.platform } = {}) {
  return [
    "# SJMR Accounting (Phase 6). This PC only: no LAN listener, no firewall rule.",
    "listen_addresses = '127.0.0.1'",
    `port = ${Number(port)}`,
    "password_encryption = 'scram-sha-256'",
    platform === "win32" ? "unix_socket_directories = ''" : "",
    "log_statement = 'none'",
    "log_min_error_statement = 'panic'",
    "fsync = on",
    "synchronous_commit = on",
    "full_page_writes = on",
    "",
  ].filter((l, i, a) => l !== "" || i === a.length - 1).join("\n");
}

export function pgHba() {
  return [
    "# SJMR Accounting: loopback only, SCRAM only.",
    "local all all scram-sha-256",
    "host all all 127.0.0.1/32 scram-sha-256",
    "host all all ::1/128 scram-sha-256",
    "host all all 0.0.0.0/0 reject",
    "host all all ::/0 reject",
    "",
  ].join("\n");
}

/** SQL for the roles. Only verifiers appear. sjmr_app: login only. sjmr_maint: create databases/roles, not superuser. */
export function rolesSql(appPw, maintPw) {
  return [
    `CREATE ROLE ${RUNTIME_USER} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${scramVerifier(appPw)}';`,
    `CREATE ROLE ${MAINT_USER} LOGIN NOSUPERUSER CREATEDB CREATEROLE NOREPLICATION PASSWORD '${scramVerifier(maintPw)}';`,
    `GRANT ${RUNTIME_USER} TO ${MAINT_USER};`,
    "CREATE ROLE sjmr_owner NOLOGIN;",
    `GRANT sjmr_owner TO ${MAINT_USER};`,
    `GRANT SET ON PARAMETER session_replication_role TO ${MAINT_USER};`,
    "REVOKE CREATE ON SCHEMA public FROM PUBLIC;",
    "REVOKE ALL ON DATABASE postgres FROM PUBLIC;",
    `GRANT CONNECT ON DATABASE postgres TO ${MAINT_USER};`,
    `ALTER ROLE postgres PASSWORD '${scramVerifier(generatePassword())}';`,
  ].join("\n") + "\n";
}

/** Windows ACLs. Connection files: the books user, Administrators, SYSTEM (and the service account for nothing). */
export function aclPlan(layout, user) {
  return [
    [layout.dir, "/inheritance:r", "/grant:r", `${user}:(OI)(CI)F`, `${ADMINS}:(OI)(CI)F`, `${SYSTEM}:(OI)(CI)F`, "/C", "/Q"],
    [layout.pgData, "/inheritance:r", "/grant:r", `${NETWORK_SERVICE}:(OI)(CI)F`, `${ADMINS}:(OI)(CI)F`, `${SYSTEM}:(OI)(CI)F`, "/C", "/Q"],
    maintPassAcl(layout),
  ];
}

// ---- Review H1: the database service (NetworkService) and this elevated setup run program files from the install folder. If a
// standard user could change those files, the user could run code as the service or as an administrator. So the program code is
// made read-only for standard users (data folders are not touched), and the service is not registered while that is not true.
const USERS = "*S-1-5-32-545";
const CODE_FILE = /\.(mjs|cjs|js|exe|dll|ps1|node)$/i;
const CODE_DIRS = ["pgsql", "node_modules", "app-window", "static", "functions", "server-fns", "winnet", "vpn"];

/** Program entries of the install folder that code is loaded from. Folders for data (books, safety copies, logs ...) are never listed. */
export function programEntries(installDir, bin) {
  const out = new Set([path.resolve(path.dirname(bin))]);
  let list = [];
  try { list = fs.readdirSync(installDir, { withFileTypes: true }); } catch { /* nothing to list */ }
  for (const e of list) {
    if (e.isFile() && CODE_FILE.test(e.name)) out.add(path.resolve(installDir, e.name));
    else if (e.isDirectory() && CODE_DIRS.includes(e.name.toLowerCase())) out.add(path.resolve(installDir, e.name));
  }
  return [...out];
}

/** icacls calls: administrators and SYSTEM full control, standard users (and the service account on pgsql) read and run only. */
export function programAclPlan(installDir, bin) {
  const pgsql = path.resolve(path.dirname(bin));
  return programEntries(installDir, bin).map((p) => {
    const dir = (() => { try { return fs.statSync(p).isDirectory(); } catch { return p === pgsql; } })();
    const inh = dir ? "(OI)(CI)" : "";
    const grants = [`${ADMINS}:${inh}F`, `${SYSTEM}:${inh}F`, `${USERS}:${inh}RX`];
    if (p === pgsql) grants.push(`${NETWORK_SERVICE}:${inh}RX`);
    return [p, "/inheritance:r", ...grants.flatMap((g) => ["/grant:r", g]), "/C", "/Q"];
  });
}

/**
 * Reads `icacls <path>` output: true when Users, Authenticated Users or Everyone (or the user group of this PC) can change,
 * write or delete. Output lines look like `  BUILTIN\Users:(I)(OI)(CI)(M)`.
 */
export function writableByStandardUsers(icaclsOutput) {
  for (const raw of String(icaclsOutput || "").split(/\r?\n/)) {
    const m = /(BUILTIN\\Users|Authenticated Users|NT AUTHORITY\\Authenticated Users|Everyone|\*?S-1-5-32-545|\*?S-1-5-11|\*?S-1-1-0)\s*:\s*((?:\([^)]*\))+)/i.exec(raw);
    if (!m) continue;
    const rights = [...m[2].matchAll(/\(([^)]*)\)/g)].flatMap((x) => x[1].toUpperCase().split(",")).filter((r) => !["I", "OI", "CI", "IO", "NP", "DENY"].includes(r));
    if (rights.some((r) => /^(F|M|W|WD|AD|DC|D|WDAC|WO|GA|GW)$/.test(r))) return true;
  }
  return false;
}

export async function hardenProgramFiles(installDir, bin, run, say) {
  if (!installDir) return "the program folder is not known";
  for (const args of programAclPlan(installDir, bin)) {
    const a = await run("icacls", args);
    if (!a.ok) return `icacls (program files) failed: ${a.out}`;
  }
  // check what was set, entry by entry: a failure to read counts as not safe
  for (const p of programEntries(installDir, bin)) {
    const a = await run("icacls", [p]);
    if (!a.ok) return `icacls could not read the access of ${p}`;
    if (writableByStandardUsers(a.out)) return `standard users can still change program files (${p}); the database service was not set up`;
  }
  say("program files are read-only for standard users");
  return "";
}

/** icacls arguments for maint.pass alone (administrators and SYSTEM only). */
export function maintPassAcl(layout) {
  return [path.join(layout.dir, MAINT_PASS_FILE), "/inheritance:r", "/grant:r", `${ADMINS}:F`, `${SYSTEM}:F`, "/C", "/Q"];
}

export function servicePlan(bin, layout, port) {
  return [
    [path.join(bin, "pg_ctl.exe"), ["register", "-N", SERVICE_NAME, "-U", SERVICE_ACCOUNT, "-D", layout.pgData, "-S", "auto", "-w", "-o", `-p ${Number(port)}`]],
    ["sc.exe", ["config", SERVICE_NAME, "start=", "delayed-auto"]],
    ["sc.exe", ["failure", SERVICE_NAME, "reset=", "86400", "actions=", "restart/10000/restart/60000/restart/60000"]],
    ["sc.exe", ["start", SERVICE_NAME]],
  ];
}

/** The data folder an existing service runs (-D "..." in sc qc BINARY_PATH_NAME), or "". */
export function serviceDataDir(qcOut) {
  const line = /BINARY_PATH_NAME\s*:\s*([^\r\n]+)/i.exec(String(qcOut || ""));
  if (!line) return "";
  const m = /\s-D\s+(?:"([^"]+)"|(\S+))/.exec(line[1]);
  return m ? (m[1] || m[2]) : "";
}

const samePath = (a, b) => path.resolve(a).replace(/[\\/]+$/, "").toLowerCase() === path.resolve(b).replace(/[\\/]+$/, "").toLowerCase();

/**
 * Registers (if missing), configures and starts the service. "Already running" (sc 1056) counts as started.
 * A service left by an earlier install at another folder: if that folder still holds a database it is never taken over
 * (clear message); if the folder is gone the old service is removed and registered again for this folder.
 */
export async function ensureService(bin, layout, port, run = defaultRun, { exists = fs.existsSync, takeOver = false, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const q = await run("sc.exe", ["query", SERVICE_NAME]);
  let registered = q.ok;
  if (registered) {
    const qc = await run("sc.exe", ["qc", SERVICE_NAME]);
    const other = qc.ok ? serviceDataDir(qc.out) : "";
    if (other && !samePath(other, layout.pgData)) {
      const holdsBooks = exists(path.join(other, "PG_VERSION"));
      if (holdsBooks && !takeOver) {
        return { ok: false, code: "SERVICE_OTHER_FOLDER", other, error: `the database service ${SERVICE_NAME} already runs the books of another install (${other}). Uninstall that copy first, or install to the same folder. Nothing was changed.` };
      }
      // Taking over (the administrator confirmed): only the Windows service entry of the other copy is removed. Its database folder is never
      // touched. Stopping the service shuts PostgreSQL down cleanly; the other copy can register its own service again when it is set up.
      if (holdsBooks) log(`the database service of another install (${other}) is taken over; that folder and its books are left as they are`);
      await run("sc.exe", ["stop", SERVICE_NAME]);
      for (let i = 0; i < 40; i++) {
        const st = await run("sc.exe", ["query", SERVICE_NAME]);
        if (!st.ok || /STOPPED/.test(st.out)) break;
        await sleep(1000);
      }
      const del = await run("sc.exe", ["delete", SERVICE_NAME]);
      if (!del.ok) return { ok: false, error: `service step failed (sc.exe delete): ${del.out}` };
      registered = false;
    }
  }
  const plan = servicePlan(bin, layout, port).slice(registered ? 1 : 0);
  if (registered) plan.unshift(["sc.exe", ["config", SERVICE_NAME, "obj=", SERVICE_ACCOUNT]]);
  for (const [file, args] of plan) {
    const r = await run(file, args);
    if (!r.ok && !(args[0] === "start" && /1056/.test(r.out))) return { ok: false, error: `service step failed (${path.basename(file)} ${args[0]}): ${r.out}` };
  }
  return { ok: true };
}

/** True for a folder inside a Windows user profile (C:\Users\<name>\...), where the service account has no access by default. */
export function underUserProfile(p) {
  return /^[a-z]:[\\/]users[\\/][^\\/]+[\\/]/i.test(String(p || "")) && !/^[a-z]:[\\/]users[\\/]public[\\/]/i.test(String(p || ""));
}

/**
 * NetworkService (the database service account) must read and run the PostgreSQL program files and pass through the
 * folders above the install and data folders. Install laptops 2026-10-31: a per-user install (AppData\Local) failed with
 * "StartService FAILED 5: Access is denied". Grants are added (never replace other entries): read+execute on pgsql\,
 * and traverse + read attributes only (this folder, not inherited) on each parent folder. maint.pass is untouched.
 */
export function serviceAccessPlan(bin, layout, extra = []) {
  const pgsql = path.dirname(bin);
  const plan = [[pgsql, "/grant", `${NETWORK_SERVICE}:(OI)(CI)RX`, "/C", "/Q"]];
  const seen = new Set();
  for (const start of [pgsql, layout.dir, ...extra]) {
    let d = path.dirname(path.resolve(start));
    while (d && path.dirname(d) !== d) {
      const k = d.toLowerCase();
      if (!seen.has(k)) { seen.add(k); plan.push([d, "/grant", `${NETWORK_SERVICE}:(X,RA)`, "/C", "/Q"]); }
      d = path.dirname(d);
    }
  }
  return plan;
}

async function grantServiceAccess(bin, layout, run, say) {
  if (underUserProfile(layout.dir) || underUserProfile(bin)) say("warning: the program or data folder is inside a user profile; the database service gets read access to it. A folder like C:\\SJMRAccounting is recommended for PostgreSQL.");
  for (const args of serviceAccessPlan(bin, layout)) {
    const a = await run("icacls", args);
    if (!a.ok) return `icacls (service access) failed: ${a.out}`;
  }
  return "";
}

/** Uninstall: stop and remove the service. The data in books\native is kept. */
export function removeServicePlan() {
  return [["sc.exe", ["stop", SERVICE_NAME]], ["sc.exe", ["delete", SERVICE_NAME]]];
}

export function parseClusterId(controldataOut) {
  const m = /Database system identifier:\s*(\d{6,25})/.exec(String(controldataOut));
  if (!m) throw new NativeConfigError("The new database id could not be read.", "NATIVE_CLUSTER_ID");
  return m[1];
}

/**
 * Runs a program that leaves a long-lived child behind (pg_ctl start leaves the database server running). Output goes to a FILE, not to pipes:
 * with pipes Node waits until every handle of the pipe is closed, and the database server inherits it, so the call only came back when the
 * 300 s time limit destroyed the pipes (Windows VM runs 2026-11-04: the server was ready 0.4 s after the launch, the step took 300 s).
 * It resolves as soon as the program itself has exited.
 */
export function runLeavingChild(file, args, opts = {}) {
  return new Promise((resolve) => {
    const out = path.join(os.tmpdir(), `sjmr-run-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}.txt`);
    let fd;
    try { fd = fs.openSync(out, "w"); } catch (err) { resolve({ ok: false, code: 1, out: String(err && err.message || err) }); return; }
    let finished = false;
    let timer = null;
    const finish = (ok, code) => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      try { fs.closeSync(fd); } catch { /* already closed */ }
      let text = "";
      try { text = fs.readFileSync(out, "utf8"); } catch { /* no output */ }
      try { fs.rmSync(out, { force: true }); } catch { /* temp file */ }
      resolve({ ok, code, out: text });
    };
    let child;
    try { child = spawn(file, args, { stdio: ["ignore", fd, fd], windowsHide: true, env: { ...process.env, ...(opts.env || {}) } }); } catch (err) { finish(false, err && err.code ? err.code : 1); return; }
    timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } finish(false, "ETIMEDOUT"); }, opts.timeout || 300000);
    child.on("error", (err) => finish(false, err && err.code ? err.code : 1));
    child.on("exit", (code, signal) => finish(code === 0, code ?? signal ?? 1));
  });
}

function defaultRun(file, args, opts = {}) {
  if (opts.leavesChild) return runLeavingChild(file, args, opts);
  return new Promise((resolve) => {
    const child = execFile(file, args, { windowsHide: true, timeout: opts.timeout || 300000, env: { ...process.env, ...(opts.env || {}) } },
      (err, stdout, stderr) => resolve({ ok: !err, code: err ? err.code ?? 1 : 0, out: String(stdout || "") + String(stderr || "") }));
    if (opts.input != null) { child.stdin.end(opts.input); }
  });
}

/** Runs the role SQL as the setup superuser over loopback (pg driver, SCRAM) and returns the cluster system identifier. */
async function defaultSql(conn, text) {
  const { default: pg } = await import("pg");
  const c = new pg.Client(conn);
  await c.connect();
  try {
    await c.query(text);
    const r = await c.query("select system_identifier::text id from pg_control_system()");
    return r.rows[0].id;
  } finally { await c.end(); }
}

const exe = (bin, name, platform) => path.join(bin, platform === "win32" ? `${name}.exe` : name);
const tidy = (s) => String(s || "").replace(/SCRAM-SHA-256\$[^'\s]+/g, "<verifier>").trim().slice(0, 300);

/**
 * Sets up the cluster once. Re-run safe: an existing complete cluster (PG_VERSION + cluster.json) is left alone and reported
 * as "attached"; a half-made data folder from an interrupted run is moved aside (never deleted) and setup starts again.
 * Returns { ok, step, attached?, clusterId?, port, error? }. Nothing secret is in the result.
 */
export async function setupNativeCluster({ root, installDir, bin, port = DEFAULT_PORT, platform = process.platform,
  user = "", run = defaultRun, sql = defaultSql, service = platform === "win32", log = () => {}, now = Date.now, takeService = false } = {}) {
  const layout = nativeLayout(root, installDir);
  const say = (m) => log(`[native-setup] ${m}`);
  let step = "layout";
  const fail = (error) => ({ ok: false, step, port, error: tidy(error) });
  const failWith = (sv) => ({ ...fail(sv.error), ...(sv.code ? { code: sv.code, other: sv.other } : {}) });
  if (fs.existsSync(path.join(layout.pgData, "PG_VERSION")) && fs.existsSync(path.join(layout.dir, "cluster.json"))) {
    say("cluster already set up; attached");
    if (platform === "win32") {
      // Reinstall / update: uninstall reset the books ACLs and removed the service; put both back.
      step = "acl"; say("step acl");
      if (!user) return fail("the Windows user name could not be read");
      for (const args of aclPlan(layout, user)) { const a = await run("icacls", args); if (!a.ok) return fail(`icacls failed: ${a.out}`); }
      if (service) {
        step = "program-files"; say("step program-files"); const hp = await hardenProgramFiles(installDir, bin, run, say); if (hp) return fail(hp);
        step = "service-access"; say("step service-access"); const ga = await grantServiceAccess(bin, layout, run, say); if (ga) return fail(ga);
        step = "service"; say("step service"); const sv = await ensureService(bin, layout, port, run, { takeOver: takeService, log: say }); if (!sv.ok) return failWith(sv);
      }
    }
    return { ok: true, step: "attached", attached: true, port };
  }
  fs.mkdirSync(layout.dir, { recursive: true, mode: 0o700 });
  if (fs.existsSync(layout.pgData)) {
    const aside = `${layout.pgData}.incomplete-${Date.now()}`;
    fs.renameSync(layout.pgData, aside);
    say(`half-made database folder moved aside to ${path.basename(aside)}`);
  }
  const superPw = generatePassword(); const appPw = generatePassword(); const maintPw = generatePassword();
  const pwFile = path.join(layout.dir, `.initdb-${process.pid}.tmp`);
  step = "initdb"; say("step initdb");
  try {
    fs.writeFileSync(pwFile, superPw + "\n", { mode: 0o600 });
    const r = await run(exe(bin, "initdb", platform), initdbArgs(layout.pgData, pwFile));
    if (!r.ok) return fail(`initdb failed: ${r.out}`);
  } finally { fs.rmSync(pwFile, { force: true }); }
  step = "config"; say("step config");
  fs.appendFileSync(path.join(layout.pgData, "postgresql.conf"), "\n" + postgresConf({ port, platform }));
  fs.writeFileSync(path.join(layout.pgData, "pg_hba.conf"), pgHba());
  step = "start"; say("step start");
  const sockOpt = platform === "win32" ? "" : ` -k ${layout.dir}`;
  const startedAt = now();
  const start = await run(exe(bin, "pg_ctl", platform), ["start", "-w", "-t", "120", "-D", layout.pgData, "-l", layout.logFile, "-o", `-p ${Number(port)}${sockOpt}`], { leavesChild: true });
  // Windows VM run 2026-11-04: this one step took about 300 s. The duration is logged; a slow start also logs pg_ctl's own words and the
  // last lines of the server log (startup lines only, no secrets), so the next run shows whether the server or the launch was slow.
  const took = Math.round((now() - startedAt) / 1000);
  say(`pg_ctl start answered after ${took} s`);
  if (took > 30) {
    say(`slow start (${new Date(startedAt).toISOString()} to ${new Date(now()).toISOString()}), pg_ctl said: ${tidy(start.out).slice(0, 240) || "(nothing)"}`);
    // Every line of the new server log with its own time (the Windows VM run of 2026-11-04 cut the tail at 600 characters and hid the later times).
    try { for (const line of fs.readFileSync(layout.logFile, "utf8").split(/\r?\n/).filter(Boolean).slice(-30)) say(`server log: ${tidy(line).slice(0, 160)}`); } catch { /* no server log yet */ }
  }
  if (!start.ok) return fail(`the database did not start: ${start.out}`);
  let stopped = false; let handedToService = false;
  const stop = async () => { if (!stopped) { stopped = true; await run(exe(bin, "pg_ctl", platform), ["stop", "-w", "-m", "fast", "-D", layout.pgData]); } };
  try {
    step = "roles"; say("step roles");
    let clusterId;
    try {
      clusterId = await sql({ host: "127.0.0.1", port, user: "postgres", password: superPw, database: "postgres" }, rolesSql(appPw, maintPw));
    } catch (err) { return fail(`roles could not be created: ${err && err.message}`); }
    step = "cluster-id"; say("step cluster-id");
    if (!/^\d{6,25}$/.test(String(clusterId || ""))) return fail("the new database id could not be read");
    step = "files"; say("step files");
    // Review L6: on Windows the file is created empty and restricted BEFORE the password is written, so the password never
    // sits in a file with the folder's inherited rights.
    const maintPath = path.join(layout.dir, MAINT_PASS_FILE);
    if (platform === "win32") {
      fs.writeFileSync(maintPath, "", { mode: 0o600 });
      const a0 = await run("icacls", maintPassAcl(layout));
      if (!a0.ok) { fs.rmSync(maintPath, { force: true }); return fail(`icacls failed: ${a0.out}`); }
    }
    fs.writeFileSync(maintPath, maintPw + "\n", { mode: 0o600 });
    writeNativeConnection(root, { host: "127.0.0.1", port, user: RUNTIME_USER, clusterId }, appPw, { pgVersion: fs.readFileSync(path.join(layout.pgData, "PG_VERSION"), "utf8").trim() });
    // The temporary server runs as the person who runs this setup, and Windows gives it a token without the Administrators group. The ACL below
    // takes that person's own rights away from the data folder (the service account keeps them), so a server still running then cannot open
    // pg_control when it shuts down: PANIC and an abnormal shutdown during setup (a test PC, 2026-11-04, data on D:). Stop it first.
    await stop();
    if (platform === "win32") {
      step = "acl"; say("step acl");
      if (!user) return fail("the Windows user name could not be read");
      for (const args of aclPlan(layout, user)) {
        const a = await run("icacls", args);
        if (!a.ok) return fail(`icacls failed: ${a.out}`);
      }
    }
    if (service) {
      if (platform === "win32") { step = "program-files"; say("step program-files"); const hp = await hardenProgramFiles(installDir, bin, run, say); if (hp) return fail(hp); }
      if (platform === "win32") { step = "service-access"; say("step service-access"); const ga = await grantServiceAccess(bin, layout, run, say); if (ga) return fail(ga); }
      step = "service"; say("step service");
      await stop(); handedToService = true;
      const sv = await ensureService(bin, layout, port, run, { takeOver: takeService, log: say });
      if (!sv.ok) return failWith(sv);
    }
    say(`cluster ready on 127.0.0.1:${port}`);
    return { ok: true, step: "done", clusterId, port };
  } finally { if (!handedToService) await stop(); }
}
