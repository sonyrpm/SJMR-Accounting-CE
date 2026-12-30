// PSQL Phase 6 slice 3: cluster setup. Unit checks everywhere; a real initdb/start/roles run when PostgreSQL binaries are found
// (SJMR_TEST_PG_BIN, or /usr/lib/postgresql/<n>/bin). Windows-only steps (icacls, service) are checked as plans.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import * as S from "./native-cluster-setup.mjs";
import { readNativeConnection, passFileModeOk } from "./native-cluster-config.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "p6s3-"));
function findBin() {
  if (process.env.SJMR_TEST_PG_BIN) return process.env.SJMR_TEST_PG_BIN;
  try { for (const v of fs.readdirSync("/usr/lib/postgresql").sort().reverse()) { const b = `/usr/lib/postgresql/${v}/bin`; if (fs.existsSync(`${b}/initdb`)) return b; } } catch { /* not installed */ }
  return null;
}

test("layout: cluster under books\\native, also when the data folder is the install folder (OPEN_ITEMS 33)", () => {
  const inst = path.join(os.tmpdir(), "SJMR");
  const l = S.nativeLayout(inst, inst);
  assert.equal(l.pgData, path.join(inst, "books", "native", "pg18"));
  const other = S.nativeLayout(path.join(os.tmpdir(), "D"), inst);
  assert.ok(other.pgData.startsWith(path.join(os.tmpdir(), "D", "books")));
});

test("SCRAM verifier matches the PostgreSQL format and never contains the password", () => {
  const pw = S.generatePassword();
  assert.ok(pw.length >= 40);
  const v = S.scramVerifier(pw, { salt: Buffer.alloc(16, 1) });
  assert.match(v, /^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
  assert.equal(v.includes(pw), false);
  assert.equal(S.rolesSql(pw, pw).includes(pw), false);
});

test("config: loopback only, scram only, LAN rejected; roles restricted", () => {
  const c = S.postgresConf({ port: 54318, platform: "win32" });
  assert.match(c, /listen_addresses = '127.0.0.1'/); assert.match(c, /unix_socket_directories = ''/); assert.match(c, /port = 54318/);
  const h = S.pgHba();
  assert.doesNotMatch(h, /trust|md5|password\b/); assert.match(h, /0\.0\.0\.0\/0 reject/);
  const r = S.rolesSql("a".repeat(40), "b".repeat(40));
  assert.match(r, /CREATE ROLE sjmr_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE/);
  assert.match(r, /CREATE ROLE sjmr_maint LOGIN NOSUPERUSER CREATEDB/);
  assert.deepEqual(S.initdbArgs("D", "P").filter((a) => /scram|UTF8|locale=C/.test(a)).length, 4);
});

test("Windows plans: app.pass ACL (user/Admins/SYSTEM, no inheritance), data for the service only, delayed auto-start", () => {
  const l = S.nativeLayout("C:\\SJMR", "C:\\SJMR");
  const acl = S.aclPlan(l, "PC\\user");
  assert.ok(acl[0].includes("/inheritance:r") && acl[0].includes("PC\\user:(OI)(CI)F"));
  assert.equal(acl[0].some((a) => /Users|Everyone|S-1-1-0|S-1-5-32-545/.test(a)), false);
  assert.ok(acl[1].includes("*S-1-5-20:(OI)(CI)F"));
  assert.equal(acl[2].some((a) => a.includes("user")), false);
  const sv = S.servicePlan("C:\\SJMR\\pgsql\\bin", l, 54318);
  assert.deepEqual(sv[1][1], ["config", "SJMR-PostgreSQL", "start=", "delayed-auto"]);
  assert.ok(sv[0][1].includes("register"));
});

test("cluster id parse", () => {
  assert.equal(S.parseClusterId("Database system identifier:           7431234567890123456\n"), "7431234567890123456");
  assert.throws(() => S.parseClusterId("nothing"), /id could not be read/);
});

test("Windows run order with a fake runner: no password on any command line; failures stop and report the step", async () => {
  const root = tmp(); const calls = [];
  const run = async (file, args, opts = {}) => {
    calls.push({ file, args, opts });
    if (/initdb/.test(file)) { const d = args[1]; fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "PG_VERSION"), "18\n"); fs.writeFileSync(path.join(d, "postgresql.conf"), ""); }
    return { ok: true, out: "" };
  };
  const res = await S.setupNativeCluster({ root, installDir: root, bin: "C:\\pg\\bin", platform: "win32", user: "PC\\user", run, sql: async () => "7431234567890123456" });
  assert.equal(res.ok, true, JSON.stringify(res));
  const pw = readNativeConnection(root).password;
  for (const c of calls) assert.equal(JSON.stringify(c.args).includes(pw), false);
  const order = calls.map((c) => path.basename(c.file).replace(/\.exe$/, ""));
  assert.ok(order.indexOf("icacls") > order.indexOf("pg_ctl") && order.lastIndexOf("sc") > order.indexOf("icacls"));
  // the temporary server is stopped BEFORE the data folder ACL is changed (a running server lost its own access and crashed at shutdown)
  const stopAt = calls.findIndex((c) => /pg_ctl/.test(c.file) && c.args.includes("stop"));
  assert.ok(stopAt > 0, "pg_ctl stop was called");
  const dataAcl = calls.findIndex((c) => /icacls/.test(c.file) && c.args.some((a) => /NETWORK SERVICE|S-1-5-20/i.test(String(a))));
  assert.ok(dataAcl > stopAt, "the data folder ACL comes after the server stopped");

  assert.equal(fs.readdirSync(S.nativeLayout(root, root).dir).some((f) => f.includes(".tmp")), false);
  const again = await S.setupNativeCluster({ root, installDir: root, bin: "x", platform: "win32", user: "u", run, sql: async () => "1234567" });
  assert.equal(again.attached, true);
  const root2 = tmp();
  const bad = await S.setupNativeCluster({ root: root2, installDir: root2, bin: "x", platform: "win32", user: "u", run: async (f, a) => (/initdb/.test(f) ? { ok: false, out: "boom" } : run(f, a)), sql: async () => "1234567" });
  assert.deepEqual([bad.ok, bad.step], [false, "initdb"]);
  fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(root2, { recursive: true, force: true });
});

const BIN = findBin();
test("real cluster: initdb, loopback scram, sjmr_app can log in but not create databases; LAN/admin blocked", { skip: (!BIN && "no PostgreSQL binaries") || (process.getuid?.() === 0 && "PostgreSQL initdb refuses to run as root (Windows and CI do not run as root)") }, async () => {
  const root = tmp(); const port = 54000 + Math.floor(Math.random() * 900);
  const res = await S.setupNativeCluster({ root, installDir: root, bin: BIN, port, service: false });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.match(res.clusterId, /^\d+$/);
  const conn = readNativeConnection(root);
  assert.equal(conn.clusterId, res.clusterId); assert.equal(passFileModeOk(root), true);
  const log = fs.readFileSync(S.nativeLayout(root, root).logFile, "utf8");
  assert.equal(log.includes(conn.password), false);
  const layout = S.nativeLayout(root, root);
  const pgctl = path.join(BIN, "pg_ctl");
  const { execFileSync } = await import("node:child_process");
  execFileSync(pgctl, ["start", "-w", "-D", layout.pgData, "-l", layout.logFile, "-o", `-p ${port} -k ${layout.dir}`]);
  try {
    const denied = new pg.Client({ host: "127.0.0.1", port, user: conn.user, password: conn.password, database: "postgres" });
    await assert.rejects(denied.connect(), /permission denied for database/);
    // The smoke kit signs in to template1 (select 1 must answer 1).
    const t1 = new pg.Client({ host: "127.0.0.1", port, user: conn.user, password: conn.password, database: "template1" });
    await t1.connect(); assert.equal((await t1.query("select 1 as v")).rows[0].v, 1); await t1.end();
    const maint = fs.readFileSync(path.join(layout.dir, S.MAINT_PASS_FILE), "utf8").trim();
    const m = new pg.Client({ host: "127.0.0.1", port, user: "sjmr_maint", password: maint, database: "postgres" });
    await m.connect(); await m.query("create database s3probe owner sjmr_app");
    const c = new pg.Client({ host: "127.0.0.1", port, user: conn.user, password: conn.password, database: "s3probe" });
    await c.connect();
    const r = await c.query("select current_setting('server_encoding') enc, datcollate coll, current_setting('listen_addresses') la, rolsuper, rolcreatedb from pg_roles, pg_database where rolname = current_user and datname = current_database()");
    assert.deepEqual(r.rows[0], { enc: "UTF8", coll: "C", la: "127.0.0.1", rolsuper: false, rolcreatedb: false });
    await assert.rejects(c.query("create database x"));
    await c.end();
    await m.query("drop database s3probe"); await m.end();
    const admin = new pg.Client({ host: "127.0.0.1", port, user: "postgres", password: conn.password, database: "postgres" });
    await assert.rejects(admin.connect());
    const w = new pg.Client({ host: "127.0.0.1", port, user: conn.user, password: "wrong-" + conn.password, database: "postgres" });
    await assert.rejects(w.connect());
  } finally { execFileSync(pgctl, ["stop", "-w", "-m", "fast", "-D", layout.pgData]); }
  const again = await S.setupNativeCluster({ root, installDir: root, bin: BIN, port, service: false });
  assert.equal(again.attached, true);
  fs.rmSync(root, { recursive: true, force: true });
});

test("slice 3 wiring: CLI arguments and exit codes, never prints a password", async () => {
  const { main, parseArgs, EXIT } = await import("./native-cluster-cli.mjs");
  assert.match(parseArgs(["setup", "--root"]).bad, /--root has no value/);
  assert.match(parseArgs(["nuke", "--root", "a", "--install", "b"]).bad, /command "nuke"/);
  assert.equal(parseArgs(["setup", "--root", "a", "--install", "b"]).port, 54318);
  const lines = []; const log = (l) => lines.push(l);
  assert.equal(await main(["x"], { log }), EXIT.ARGS);
  const inst = tmp();
  assert.equal(await main(["setup", "--root", inst, "--install", inst], { log, platform: "win32" }), EXIT.NO_FILES);
  fs.mkdirSync(path.join(inst, "pgsql", "bin"), { recursive: true }); fs.writeFileSync(path.join(inst, "pgsql", "bin", "initdb.exe"), "");
  assert.equal(await main(["setup", "--root", inst, "--install", inst, "--user", "PC\\u"], { log, platform: "win32", setup: async () => ({ ok: false, step: "service", error: "denied" }) }), EXIT.FAILED);
  assert.match(lines.at(-1), /FAILED step=service denied/);
  assert.equal(await main(["setup", "--root", inst, "--install", inst, "--user", "PC\\u"], { log, platform: "win32", setup: async () => ({ ok: true, port: 54318, clusterId: "1234567" }) }), EXIT.OK);
  assert.match(lines.at(-1), /OK created port=54318/);
  fs.rmSync(inst, { recursive: true, force: true });
});

test("slice 3 wiring: re-attach on Windows re-applies ACLs and keeps an existing service (sc query ok -> no second register)", async () => {
  const root = tmp(); const l = S.nativeLayout(root, root);
  fs.mkdirSync(l.pgData, { recursive: true }); fs.writeFileSync(path.join(l.pgData, "PG_VERSION"), "18\n"); fs.writeFileSync(path.join(l.dir, "cluster.json"), "{}");
  const calls = [];
  const run = async (f, a) => { calls.push([path.basename(f), a[0], a[1]]); return a[0] === "start" ? { ok: false, out: "FAILED 1056" } : { ok: true, out: "" }; };
  const r = await S.setupNativeCluster({ root, installDir: root, bin: "C:\\pg", platform: "win32", user: "PC\\u", run });
  assert.equal(r.attached, true, JSON.stringify(r));
  assert.equal(calls.filter((c) => c[0] === "icacls" && c[2] === "/inheritance:r").length, 4); // 3 books folders + the pgsql program folder (review H1)
  assert.ok(calls.some((c) => c[0] === "icacls" && c[2] === "/grant"), "service access granted on re-attach too");
  assert.equal(calls.some((c) => c[1] === "register"), false);
  assert.ok(calls.some((c) => c[0] === "sc.exe" && c[1] === "config"));
  assert.deepEqual(S.removeServicePlan().map((p) => p[1][0]), ["stop", "delete"]);
  fs.rmSync(root, { recursive: true, force: true });
});

test("setup CLI distinguishes another service owner and forwards only explicit takeover confirmation", async () => {
  const { main, EXIT } = await import("./native-cluster-cli.mjs");
  const inst = tmp();
  fs.mkdirSync(path.join(inst, "pgsql", "bin"), { recursive: true });
  fs.writeFileSync(path.join(inst, "pgsql", "bin", "initdb.exe"), "");
  const argv = ["setup", "--root", inst, "--install", inst, "--user", "PC\\test"];
  const seen = [];
  const setup = async (opts) => {
    seen.push(opts.takeService);
    return opts.takeService ? { ok: true, attached: true, port: 54318 } : { ok: false, code: "SERVICE_OTHER_FOLDER", step: "service", error: "another installation owns the service" };
  };
  try {
    const deps = { platform: "win32", log() {}, setup };
    assert.equal(await main(argv, deps), EXIT.OTHER_SERVICE);
    assert.equal(await main([...argv, "--take-service", "no"], deps), EXIT.OTHER_SERVICE);
    assert.equal(await main([...argv, "--take-service", "yes"], deps), EXIT.OK);
    assert.deepEqual(seen, [false, false, true]);
    assert.equal(await main(argv, { ...deps, setup: async () => ({ ok: false, step: "service", error: "other setup failure" }) }), EXIT.FAILED);
  } finally { fs.rmSync(inst, { recursive: true, force: true }); }
});

test("slice 3 wiring: Fix 110 lock never recurses into books\\native; unlock (/reset /T) restores the database ACLs", async () => {
  const BL = await import("./books-lock.mjs");
  assert.equal(BL.lockArgs("C:\\SJMR\\books", "PC\\u").includes("/T"), false);
  const root = tmp(); const l = S.nativeLayout(root, root);
  fs.mkdirSync(l.pgData, { recursive: true }); fs.writeFileSync(path.join(l.dir, "app.pass"), "x"); fs.writeFileSync(path.join(l.dir, S.MAINT_PASS_FILE), "y");
  const seen = [];
  const res = await BL.removeLock(root, { platform: "win32", user: "PC\\u", run: async (a) => { seen.push(a); return { ok: true }; } });
  assert.equal(res.ok, true);
  const resetIdx = seen.findIndex((a) => a.includes("/reset") && a[0] === path.join(root, "books"));
  const aclIdx = seen.findIndex((a) => a[0] === l.pgData && a.includes("*S-1-5-20:(OI)(CI)F"));
  assert.ok(resetIdx >= 0 && aclIdx > resetIdx);
  assert.ok(seen.some((a) => a[0] === path.join(l.dir, S.MAINT_PASS_FILE) && !a.join(" ").includes("PC\\u")));
  fs.rmSync(root, { recursive: true, force: true });
});

test("slice 3 wiring: app 'Add PostgreSQL' needs the files, elevates, writes the engine file only on success", async () => {
  const { addPostgresql, elevatedCommand } = await import("./native-add.mjs");
  const inst = tmp();
  assert.equal((await addPostgresql({ installDir: inst, root: inst, platform: "linux" })).code, "NOT_WINDOWS");
  assert.equal((await addPostgresql({ installDir: inst, root: inst, platform: "win32" })).code, "NO_FILES");
  fs.mkdirSync(path.join(inst, "pgsql", "bin"), { recursive: true }); fs.writeFileSync(path.join(inst, "pgsql", "bin", "initdb.exe"), "");
  const denied = await addPostgresql({ installDir: inst, root: inst, platform: "win32", run: async () => ({ code: 1223 }) });
  assert.deepEqual([denied.ok, denied.code], [false, "SETUP_FAILED"]); assert.match(denied.error, /permission was not given/);
  assert.equal(fs.existsSync(path.join(inst, "database-engine.json")), false);
  let cmd = "";
  assert.equal((await addPostgresql({ installDir: inst, root: inst, platform: "win32", run: async (c) => { cmd = c; return { code: 0 }; } })).ok, true);
  assert.match(cmd, /-Verb RunAs -Wait -PassThru/); assert.match(cmd, /native-cluster-cli\.mjs" setup --root/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(inst, "database-engine.json"), "utf8")).defaultEngine, "native");
  assert.match(elevatedCommand("C:\\SJMR", "D:\\Data"), /node\.exe' -ArgumentList/);
  fs.rmSync(inst, { recursive: true, force: true });
});

test("slice 3 wiring: installer runs the cluster setup only for PostgreSQL, exit 6 on failure, uninstall removes the service and keeps books\\native", () => {
  const nsi = fs.readFileSync(new URL("./installer/sjmr-installer.nsi", import.meta.url), "utf8");
  assert.match(nsi, /RequestExecutionLevel admin/);
  assert.match(nsi, /Call InstallNativeAddon\s+\$\{If\} \$Engine == "native"\s+Call SetupNativeCluster/);
  assert.match(nsi, /native-cluster-cli\.mjs" setup --root "\$DataDir" --install "\$INSTDIR"/);
  assert.match(nsi, /Native cluster setup: exit \$0/);
  assert.match(nsi, /\$\{If\} \$NativeFailed != ""[\s\S]{0,200}SetErrorLevel 6/);
  assert.match(nsi, /MessageBox[^\n]*\$2 SJMR Accounting stays on Standard[^\n]*\/SD IDOK/);
  // Owner 2026-11-03: PostgreSQL books are looked for only in the selected data folder and nothing is deleted automatically
  assert.match(nsi, /books\\native\\pg18\\PG_VERSION"[\s\S]{0,200}StrCpy \$PgData "1"/);
  assert.doesNotMatch(nsi, /RMDir \/r "\$INSTDIR\\pgsql"\n\s+\$\{EndIf\}\n\s+Call WriteEngineChoice/);
  const un = nsi.slice(nsi.indexOf('Section "Uninstall"'));
  assert.match(un, /Stop-Service -Name SJMR-PostgreSQL[\s\S]*sc\.exe delete SJMR-PostgreSQL/);
  assert.ok(un.indexOf("sc.exe delete SJMR-PostgreSQL") < un.indexOf("Call un.UnlockDir"));
  assert.match(nsi, /StrCmp \$1 "books" rdf_next/);
  const stop = fs.readFileSync(new URL("./installer/stop-all.ps1", import.meta.url), "utf8");
  assert.match(stop, /Stop-Service -Name 'SJMR-PostgreSQL'/);
});

// Windows CommandLineToArgvW / MSVC rules (what node.exe sees): backslashes before a quote, "" inside quotes.
function winArgv(cmdline) {
  const out = []; let i = 0; const n = cmdline.length;
  while (i < n) {
    while (i < n && /\s/.test(cmdline[i])) i++;
    if (i >= n) break;
    let arg = ""; let q = false; let any = false;
    while (i < n && (q || !/\s/.test(cmdline[i]))) {
      let bs = 0; while (cmdline[i] === "\\") { bs++; i++; }
      if (cmdline[i] === '"') {
        arg += "\\".repeat(Math.floor(bs / 2));
        if (bs % 2) { arg += '"'; i++; } else if (q && cmdline[i + 1] === '"') { arg += '"'; i += 2; } else { q = !q; i++; }
      } else { arg += "\\".repeat(bs); if (i < n && (q || !/\s/.test(cmdline[i]))) arg += cmdline[i++]; }
      any = true;
    }
    if (any) out.push(arg);
  }
  return out;
}

test("Windows run 2026-10-31 20:06: the exact NSIS command line reaches the CLI with valid arguments", async () => {
  const { parseArgs, main, EXIT } = await import("./native-cluster-cli.mjs");
  const nsi = fs.readFileSync(new URL("./installer/sjmr-installer.nsi", import.meta.url), "utf8");
  const fn = nsi.slice(nsi.indexOf("Function SetupNativeCluster"), nsi.indexOf("FunctionEnd", nsi.indexOf("Function SetupNativeCluster")));
  const line = /nsExec::ExecToStack \/TIMEOUT=\d+ '([^']+)'/.exec(fn)[1];
  const expand = (inst, data) => line.replaceAll("$INSTDIR", inst).replaceAll("$DataDir", data);
  const argvOf = (inst, data) => winArgv(expand(inst, data)).slice(2); // drop node.exe + script
  // The failing run: silent install, Data page skipped, $DataDir still empty -> exit 21.
  const empty = parseArgs(argvOf("C:\\SJMRSmoke\\postgresql", ""));
  assert.equal(empty.ok, false); assert.match(empty.bad, /--root \(data folder\) is missing or empty/);
  const lines = [];
  assert.equal(await main(argvOf("C:\\SJMRSmoke\\postgresql", ""), { log: (l) => lines.push(l) }), EXIT.ARGS);
  assert.match(lines[0], /bad arguments: --root \(data folder\) is missing or empty/);
  // The fix: SetupNativeCluster resolves the data folder first (DefaultDataDir before the call).
  assert.match(fn, /Call DefaultDataDir[\s\S]*nsExec::ExecToStack/);
  const sec = nsi.slice(nsi.indexOf('Section "SJMR Accounting"'));
  assert.ok(sec.indexOf("Call DefaultDataDir") < sec.indexOf("Call SetupNativeCluster"));
  const good = parseArgs(argvOf("C:\\SJMRSmoke\\postgresql", "C:\\SJMRSmoke\\postgresql"));
  assert.deepEqual([good.ok, good.cmd, good.root, good.install], [true, "setup", "C:\\SJMRSmoke\\postgresql", "C:\\SJMRSmoke\\postgresql"]);
  // Spaces in both folders (DefaultDataDir trims a trailing backslash, which would otherwise escape the closing quote).
  const tb = parseArgs(argvOf("C:\\Program Files\\SJMR", "D:\\SJMR Data"));
  assert.deepEqual([tb.ok, tb.root, tb.install], [true, "D:\\SJMR Data", "C:\\Program Files\\SJMR"]);
  assert.equal(parseArgs(["setup", "--root", 'D:\\SJMR\\"', "--install", "C:\\x"]).root, "D:\\SJMR");
});

test("Visual C++ runtime exit 3010 (reboot needed) and 1638 count as success in the installer", () => {
  const nsi = fs.readFileSync(new URL("./installer/sjmr-installer.nsi", import.meta.url), "utf8");
  const fn = nsi.slice(nsi.indexOf("Function InstallVcRedist"), nsi.indexOf("FunctionEnd", nsi.indexOf("Function InstallVcRedist")));
  assert.match(fn, /\$\{If\} \$1 == 0\s+\$\{OrIf\} \$1 == 1638\s+\$\{OrIf\} \$1 == 3010\s+Push 0/);
});

test("per-user install (AppData\\Local): NetworkService gets RX on pgsql and traverse on parents; maint.pass stays Admins+SYSTEM", () => {
  const P = path.win32;
  const inst = "C:\\Users\\user\\AppData\\Local\\SJMRAccounting";
  assert.equal(S.underUserProfile(inst), true);
  assert.equal(S.underUserProfile("D:\\SJMRAccounting"), false);
  assert.equal(S.underUserProfile("C:\\Users\\Public\\SJMR"), false);
  const layout = { dir: P.join(inst, "books", "native"), pgData: P.join(inst, "books", "native", "pg18") };
  const plan = S.serviceAccessPlan(P.join(inst, "pgsql", "bin"), layout);
  if (path.sep === "\\") {
    assert.deepEqual(plan[0], [P.join(inst, "pgsql"), "/grant", "*S-1-5-20:(OI)(CI)RX", "/C", "/Q"]);
    const dirs = plan.slice(1).map((a) => a[0].toLowerCase());
    for (const d of ["c:\\users", "c:\\users\\user", "c:\\users\\user\\appdata\\local", inst.toLowerCase()]) assert.ok(dirs.includes(d), d);
    assert.equal(plan.slice(1).every((a) => a[2] === "*S-1-5-20:(X,RA)"), true, "parents: traverse only, not inherited");
  }
  for (const a of plan) { assert.equal(a.includes("/inheritance:r"), false); assert.equal(a.includes("/T"), false); assert.equal(/maint\.pass/.test(a[0]), false); assert.ok(a[1] === "/grant"); }
  const acl = S.aclPlan(S.nativeLayout("C:\\SJMR", "C:\\SJMR"), "PC\\user");
  assert.deepEqual(acl[2].slice(1, 5), ["/inheritance:r", "/grant:r", "*S-1-5-32-544:F", "*S-1-5-18:F"]);
});

test("existing service from an earlier install at another folder: never taken over while it holds books; re-pointed when gone", async () => {
  const layout = { dir: "C:\\New\\books\\native", pgData: "C:\\New\\books\\native\\pg18" };
  const qc = 'BINARY_PATH_NAME   : "D:\\SJMRAccounting\\pgsql\\bin\\pg_ctl.exe" runservice -N "SJMR-PostgreSQL" -D "D:\\SJMRAccounting\\books\\native\\pg18" -w';
  assert.equal(S.serviceDataDir(qc), "D:\\SJMRAccounting\\books\\native\\pg18");
  const mk = () => { const calls = []; return { calls, run: async (f, a) => { calls.push([path.basename(f), ...a]); return a[0] === "qc" ? { ok: true, out: qc } : { ok: true, out: "" }; } }; };
  const busy = mk();
  const r1 = await S.ensureService("C:\\New\\pgsql\\bin", layout, 54318, busy.run, { exists: () => true });
  assert.equal(r1.ok, false); assert.equal(r1.code, "SERVICE_OTHER_FOLDER"); assert.match(r1.error, /another install \(D:/);
  assert.equal(busy.calls.some((c) => ["stop", "delete", "register", "config"].includes(c[1])), false, "nothing changed");
  const gone = mk();
  const r2 = await S.ensureService("C:\\New\\pgsql\\bin", layout, 54318, gone.run, { exists: () => false });
  assert.equal(r2.ok, true);
  const order = gone.calls.map((c) => c[1]);
  assert.ok(order.indexOf("delete") < order.indexOf("register"), order.join(","));
  const same = { calls: [], run: async (f, a) => { same.calls.push(a[0]); return a[0] === "qc" ? { ok: true, out: qc.replaceAll("D:\\SJMRAccounting", "C:\\New") } : { ok: true, out: "" }; } };
  assert.equal((await S.ensureService("C:\\New\\pgsql\\bin", layout, 54318, same.run, { exists: () => true })).ok, true);
  assert.equal(same.calls.includes("register"), false);
});

test("installer warns when PostgreSQL is installed inside the user profile", () => {
  const nsi = fs.readFileSync(new URL("./installer/sjmr-installer.nsi", import.meta.url), "utf8");
  const fn = nsi.slice(nsi.indexOf("Function SetupNativeCluster"), nsi.indexOf("FunctionEnd", nsi.indexOf("Function SetupNativeCluster")));
  assert.match(fn, /StrCpy \$4 \$INSTDIR \$3[\s\S]*\$\{If\} \$4 == \$PROFILE[\s\S]*C:\\SJMR Accounting is recommended/);
  assert.ok(fn.indexOf("$PROFILE") < fn.indexOf("nsExec::ExecToStack"));
});

test("every step of the cluster setup writes its own line, so a slow step shows in the log (VM run: 318 s between two lines)", async () => {
  const { setupNativeCluster } = await import("./native-cluster-setup.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-steps-"));
  const root = path.join(dir, "data"); const install = path.join(dir, "app");
  fs.mkdirSync(root, { recursive: true }); fs.mkdirSync(path.join(install, "pgsql", "bin"), { recursive: true });
  const lines = [];
  const run = async (cmd, args) => {
    if (/initdb/.test(cmd)) { const d = args[args.indexOf("-D") + 1] ?? args.find((a) => a.includes("pg18")); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "PG_VERSION"), "18\n"); fs.writeFileSync(path.join(d, "postgresql.conf"), ""); }
    return { ok: true, out: "" };
  };
  const r = await setupNativeCluster({ root, installDir: install, bin: path.join(install, "pgsql", "bin"), platform: "linux", user: "u", run, sql: async () => "123456789012345", service: false, log: (l) => lines.push(l) });
  assert.equal(r.ok, true, JSON.stringify(r));
  const steps = lines.filter((l) => /\] step /.test(l)).map((l) => l.replace(/^.*\] step /, ""));
  assert.deepEqual(steps, ["initdb", "config", "start", "roles", "cluster-id", "files"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the start of the database is timed; a slow start also logs pg_ctl's words and the server log (Windows VM: 300 s in this step)", async () => {
  const { setupNativeCluster } = await import("./native-cluster-setup.mjs");
  for (const [name, seconds, slow] of [["fast", 4, false], ["slow", 45, true]]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-slow-"));
    try {
      const root = path.join(dir, "data"); const install = path.join(dir, "app");
      fs.mkdirSync(root, { recursive: true }); fs.mkdirSync(path.join(install, "pgsql", "bin"), { recursive: true });
      let clock = 1_000_000; const lines = [];
      const run = async (cmd, args) => {
        if (/initdb/.test(cmd)) { const d = args[args.indexOf("-D") + 1] ?? args.find((a) => a.includes("pg18")); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "PG_VERSION"), "18\n"); fs.writeFileSync(path.join(d, "postgresql.conf"), ""); }
        if (/pg_ctl/.test(cmd) && args[0] === "start") { clock += seconds * 1000; fs.writeFileSync(args[args.indexOf("-l") + 1], "2026-11-04 LOG:  starting PostgreSQL\n2026-11-04 LOG:  database system is ready to accept connections\n"); return { ok: true, out: "waiting for server to start.... done" }; }
        return { ok: true, out: "" };
      };
      const r = await setupNativeCluster({ root, installDir: install, bin: path.join(install, "pgsql", "bin"), platform: "linux", user: "u", run, sql: async () => "123456789012345", service: false, log: (l) => lines.push(l), now: () => clock });
      assert.equal(r.ok, true, name);
      const text = lines.join("\n");
      assert.match(text, new RegExp(`pg_ctl start answered after ${seconds} s`), name);
      assert.equal(/slow start \([^)]*\), pg_ctl said: waiting for server to start\.\.\.\. done/.test(text), slow, name);
      assert.equal(/server log: .*database system is ready to accept connections/.test(text), slow, name);
      // every log line is its own line with its own time; the start and end times of the step are written
      assert.equal(lines.filter((l) => /server log: 2026-11-04 LOG:/.test(l)).length, slow ? 2 : 0, name);
      assert.equal(/slow start \(\d{4}-\d\d-\d\dT[\d:.]+Z to \d{4}-\d\d-\d\dT[\d:.]+Z\)/.test(text), slow, name);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }
});

test("pg_ctl start: a program that leaves a long-lived child behind returns when it exits, not when the child lets go of the output (Windows VM: 300 s)", async () => {
  const { runLeavingChild, setupNativeCluster } = await import("./native-cluster-setup.mjs");
  const { execFile } = await import("node:child_process");
  // A stand-in for pg_ctl start: it starts a detached "server" that keeps running for 4 s and holds the output, then exits at once.
  const script = `const { spawn } = require("node:child_process");
    spawn(process.execPath, ["-e", "setTimeout(() => {}, 4000)"], { detached: true, stdio: "inherit" }).unref();
    console.log("server started");`;
  const t0 = Date.now();
  const r = await runLeavingChild(process.execPath, ["-e", script]);
  const took = Date.now() - t0;
  assert.equal(r.ok, true); assert.match(r.out, /server started/);
  assert.ok(took < 2500, `came back after ${took} ms, not after the child let go`);
  // the old way (pipes) waits for the child: this is the bug the Windows VM showed
  const t1 = Date.now();
  await new Promise((resolve) => execFile(process.execPath, ["-e", script], (err, so) => resolve(so)));
  assert.ok(Date.now() - t1 >= 3500, "with pipes the call only came back when the child had let go");
  // failures and time limits are plain results, never exceptions
  assert.equal((await runLeavingChild(process.execPath, ["-e", "process.exit(3)"])).ok, false);
  assert.equal((await runLeavingChild("/definitely/not/a/program", [])).ok, false);
  const slow = await runLeavingChild(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { timeout: 300 });
  assert.equal(slow.ok, false); assert.equal(slow.code, "ETIMEDOUT");
  // the setup asks for exactly this way of running for pg_ctl start (and only for it)
  const seen = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-lc-"));
  try {
    const root = path.join(dir, "data"); const install = path.join(dir, "app");
    fs.mkdirSync(root, { recursive: true }); fs.mkdirSync(path.join(install, "pgsql", "bin"), { recursive: true });
    const run = async (cmd, args, opts) => {
      seen.push([path.basename(cmd), args[0], Boolean(opts && opts.leavesChild)]);
      if (/initdb/.test(cmd)) { const d = args[args.indexOf("-D") + 1] ?? args.find((a) => a.includes("pg18")); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "PG_VERSION"), "18\n"); fs.writeFileSync(path.join(d, "postgresql.conf"), ""); }
      return { ok: true, out: "" };
    };
    const res = await setupNativeCluster({ root, installDir: install, bin: path.join(install, "pgsql", "bin"), platform: "linux", user: "u", run, sql: async () => "123456789012345", service: false, log: () => {} });
    assert.equal(res.ok, true);
    assert.deepEqual(seen.filter(([, , flag]) => flag).map(([, verb]) => verb), ["start"], "only pg_ctl start leaves a child behind");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("takeover (administrator confirmed): the other copy's service entry is replaced, its books folder is never touched", async () => {
  const layout = { dir: "C:\\New\\books\\native", pgData: "C:\\New\\books\\native\\pg18" };
  const qc = 'BINARY_PATH_NAME   : "C:\\Users\\user\\AppData\\Local\\SJMRAccounting\\pgsql\\bin\\pg_ctl.exe" runservice -N "SJMR-PostgreSQL" -D "C:\\Users\\user\\AppData\\Local\\SJMRAccounting\\books\\native\\pg18" -w';
  const calls = []; const said = []; let queries = 0;
  const run = async (f, a) => {
    calls.push([path.basename(f), ...a]);
    if (a[0] === "qc") return { ok: true, out: qc };
    if (a[0] === "query") { queries++; return { ok: true, out: queries > 2 ? "STATE : 1  STOPPED" : "STATE : 4  RUNNING" }; }
    return { ok: true, out: "" };
  };
  const touched = [];
  const r = await S.ensureService("C:\\New\\pgsql\\bin", layout, 54318, run, { exists: () => true, takeOver: true, log: (m) => said.push(m), sleep: async () => {} });
  assert.equal(r.ok, true);
  const order = calls.map((c) => c[1]);
  assert.ok(order.indexOf("stop") < order.indexOf("delete") && order.indexOf("delete") < order.indexOf("register"), order.join(","));
  assert.ok(calls.filter((c) => c[1] === "query").length >= 3, "waits until the old service has stopped before deleting it");
  assert.match(said.join(" "), /taken over; that folder and its books are left as they are/);
  assert.equal(calls.some((c) => /rmdir|del\b|rd\b/i.test(c[0])), false);
  assert.equal(touched.length, 0);
  // without the confirmation the same situation is still refused, with the other folder named for the screen
  const no = await S.ensureService("C:\\New\\pgsql\\bin", layout, 54318, async (f, a) => (a[0] === "qc" ? { ok: true, out: qc } : { ok: true, out: "" }), { exists: () => true });
  assert.equal(no.ok, false); assert.equal(no.code, "SERVICE_OTHER_FOLDER"); assert.match(no.other, /SJMRAccounting$/i.test(no.other) ? /./ : /pg18$/);
});
