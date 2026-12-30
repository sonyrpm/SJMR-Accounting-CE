// PSQL Phase 6 slice 1 (Plan v3 12, Phase 5 decision 28.4): the native connection files written by the updater/installer.
// <data>/books/native/cluster.json = { host, port, user, clusterId, pgVersion, writtenAt } (no secret)
// <data>/books/native/app.pass   = runtime role password only (file mode 0600; on Windows the installer sets the ACL).
// The password is never logged, never put in an error message, a report or a command line.
import fs from "node:fs";
import path from "node:path";

export const CLUSTER_FILE = "cluster.json";
export const PASS_FILE = "app.pass";
export const DEFAULT_PORT = 54318;
export const RUNTIME_USER = "sjmr_app";
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export class NativeConfigError extends Error {
  constructor(message, code = "NATIVE_CONFIG") { super(message); this.code = code; }
}

// OPEN_ITEMS 33: the uninstaller removes everything in the install folder except books\, and the data folder defaults to the
// install folder, so the connection files and the cluster live under <root>/books/native (kept on uninstall).
// <root>/native is the slice 1 location; it is only read (never written) so an early test setup still opens.
export function nativeDir(root) { return path.join(root, "books", "native"); }
export function legacyNativeDir(root) { return path.join(root, "native"); }
function readDir(root) {
  const d = nativeDir(root);
  if (!fs.existsSync(path.join(d, CLUSTER_FILE)) && fs.existsSync(path.join(legacyNativeDir(root), CLUSTER_FILE))) return legacyNativeDir(root);
  return d;
}

/** Checks a connection shape. Loopback only (Plan v3 12: no firewall rule, no LAN listener). Never echoes the password. */
export function validateConnection(cfg) {
  if (!cfg || typeof cfg !== "object") throw new NativeConfigError("The new database connection file is damaged.");
  const host = String(cfg.host || "127.0.0.1");
  if (!LOOPBACK.has(host)) throw new NativeConfigError("The new database must listen on this PC only (127.0.0.1).", "NATIVE_NOT_LOOPBACK");
  const port = Number(cfg.port ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new NativeConfigError("The new database port is not valid.");
  const user = String(cfg.user || RUNTIME_USER);
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(user)) throw new NativeConfigError("The new database user name is not valid.");
  if (["postgres", "sjmr_maint"].includes(user)) throw new NativeConfigError("The app must connect with its restricted role, not an admin role.", "NATIVE_ROLE");
  const clusterId = cfg.clusterId == null ? null : String(cfg.clusterId);
  if (clusterId !== null && !/^\d{6,25}$/.test(clusterId)) throw new NativeConfigError("The new database cluster id is not valid.");
  return { host, port, user, clusterId };
}

function durableWrite(file, text, mode) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  const fd = fs.openSync(tmp, "w", mode);
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  if (mode !== undefined) { try { fs.chmodSync(tmp, mode); } catch { /* Windows: ACL set by the installer */ } }
  fs.renameSync(tmp, file);
  try { const d = fs.openSync(path.dirname(file), "r"); fs.fsyncSync(d); fs.closeSync(d); } catch { /* Windows: no dir fsync */ }
}

/** Written by the updater after the cluster is up. Password first, then cluster.json (its presence means "complete"). */
export function writeNativeConnection(root, cfg, password, { pgVersion = null } = {}) {
  const c = validateConnection(cfg);
  const pw = String(password ?? "");
  if (pw.length < 24 || /[\r\n]/.test(pw)) throw new NativeConfigError("The generated database password is not acceptable.", "NATIVE_PASSWORD");
  const dir = nativeDir(root);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  durableWrite(path.join(dir, PASS_FILE), pw + "\n", 0o600);
  durableWrite(path.join(dir, CLUSTER_FILE), JSON.stringify({ ...c, pgVersion, writtenAt: new Date().toISOString() }, null, 2), 0o644);
  return c;
}

/** Reads both files. Missing files = NATIVE_NOT_INSTALLED (never "create an empty company"). */
export function readNativeConnection(root) {
  const dir = readDir(root);
  let raw;
  try { raw = JSON.parse(fs.readFileSync(path.join(dir, CLUSTER_FILE), "utf8")); } catch (err) {
    if (err && err.code === "ENOENT") throw new NativeConfigError("The new database is not installed on this PC.", "NATIVE_NOT_INSTALLED");
    throw new NativeConfigError("The new database connection file is damaged.");
  }
  const c = validateConnection(raw);
  let password;
  try { password = fs.readFileSync(path.join(dir, PASS_FILE), "utf8").replace(/\r?\n$/, ""); } catch {
    throw new NativeConfigError("The new database password file is missing.", "NATIVE_NOT_INSTALLED");
  }
  if (!password) throw new NativeConfigError("The new database password file is empty.", "NATIVE_NOT_INSTALLED");
  return { ...c, password };
}

/** POSIX only: app.pass must not be readable by group/others. Windows ACLs are checked by the Windows kit. */
export function passFileModeOk(root) {
  if (process.platform === "win32") return null;
  const st = fs.statSync(path.join(readDir(root), PASS_FILE));
  return (st.mode & 0o077) === 0;
}
