// Before the program asks Windows for administrator permission to move, create or switch back a company, the database must be running and
// answering. A stopped service used to end in "(code 20)" after the Windows prompt. Now the person gets a plain reason first, with no prompt,
// and nothing is started or changed. Windows only (elsewhere the elevated steps refuse by themselves).
import { serviceInfo } from "./db-dev-status.mjs";
import { readNativeConnection } from "./native-cluster-config.mjs";
import { pgClient } from "./native-company-db.mjs";
import { serviceDataDir, nativeLayout } from "./native-cluster-setup.mjs";

// The login file names a user, not a database, and the pg client then asks for a database with the USER's name ("sjmr_app"), which does not exist
// (In a virtual PC every pre-flight said "running but does not answer"). Setup takes CONNECT on "postgres" away from everybody
// but the maintenance role, and template1 is the database the application login can always open.
export const PREFLIGHT_DATABASE = "template1";

export async function defaultConnect(conn, timeoutMs, client = pgClient) {
  const c = await client({ ...conn, database: PREFLIGHT_DATABASE, connectionTimeoutMillis: timeoutMs });
  try { await c.query("select 1"); } finally { await c.end().catch(() => {}); }
}

/** { ok: true } or { ok: false, code, error } in plain words. */
export async function checkNativeReady({ root, platform = process.platform, service = serviceInfo, connect = defaultConnect, timeoutMs = 6000 } = {}) {
  if (platform !== "win32") return { ok: true, skipped: true };
  let sv;
  try { sv = await service(platform); } catch { sv = { supported: true, state: "UNKNOWN" }; }
  if (sv && sv.supported === false) return { ok: true, skipped: true };
  const state = String(sv?.state || "UNKNOWN").toUpperCase();
  // The service runs ANOTHER copy's database (a test PC: a service of an earlier per-user install under C:\Users\user\...): starting it would not help.
  try {
    const other = serviceDataDir(`BINARY_PATH_NAME : ${sv?.binaryPath || ""}`);
    const mine = nativeLayout(root).pgData;
    const norm = (p) => String(p).replace(/[\\/]+$/, "").replace(/\//g, "\\").toLowerCase();
    if (other && norm(other) !== norm(mine)) return { ok: false, code: "SERVICE_OTHER_INSTALL", error: `The database service SJMR-PostgreSQL belongs to another SJMR copy (${other}), not to these books. It cannot be used here. Remove that copy, or ask the developer. Nothing was changed.` };
  } catch { /* the layout could not be worked out: the checks below decide */ }
  if (state === "NOT INSTALLED") return { ok: false, code: "SERVICE_MISSING", error: "The SJMR database service is not installed on this PC, although PostgreSQL is chosen. Run SJMR setup again, or ask the developer. Nothing was changed." };
  if (state === "START_PENDING") return { ok: false, code: "SERVICE_STARTING", error: "The SJMR database service is still starting (this can take a few minutes after Windows starts). Wait a minute and try again. Nothing was changed." };
  if (state !== "RUNNING") return { ok: false, code: "SERVICE_NOT_RUNNING", error: `The SJMR database service is not running (${state.toLowerCase().replace(/_/g, " ")}). Start the service SJMR-PostgreSQL in Windows Services (or restart the PC), then try again. Nothing was changed.` };
  let conn;
  try { conn = readNativeConnection(root); } catch (err) { return { ok: false, code: "NO_LOGIN", error: `${String(err && err.message || "The database login file could not be read.").replace(/\.$/, "")}. Nothing was changed.` }; }
  try { await connect(conn, timeoutMs); } catch (err) {
    const why = String(err && err.message || "").replace(/password[^\s]*\s*\S*/gi, "[hidden]").slice(0, 140);
    return { ok: false, code: "NO_ANSWER", error: `The SJMR database service is running but does not answer${why ? ` (${why})` : ""}. Wait a minute and try again, or restart the PC. Nothing was changed.` };
  }
  return { ok: true };
}
