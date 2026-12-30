// Developer → Database panel (read-only): engine, service, connection, folders, safety copies and queue.
// Never reads app.pass or maint.pass and never returns a password; cluster.json holds no secret.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { CLUSTER_FILE, DEFAULT_PORT, nativeDir, legacyNativeDir } from "./native-cluster-config.mjs";
import { SERVICE_NAME } from "./native-cluster-setup.mjs";

const SECRET_KEYS = /pass|secret|token|key/i;

/** cluster.json without any secret-looking field (it should have none; this is a second guard). */
export function readClusterInfo(root) {
  for (const dir of [nativeDir(root), legacyNativeDir(root)]) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, CLUSTER_FILE), "utf8"));
      const out = {};
      for (const [k, v] of Object.entries(raw || {})) if (!SECRET_KEYS.test(k)) out[k] = v;
      return { dir, ...out };
    } catch { /* try the next place */ }
  }
  return null;
}

/** `sc query` → { state }, `sc qc` → { startType, account }. */
export function parseScQuery(text) {
  const m = /STATE\s*:\s*\d+\s+(\w+)/i.exec(String(text || ""));
  return m ? m[1].toUpperCase() : "";
}
export function parseScQc(text) {
  const s = String(text || "");
  const start = /START_TYPE\s*:\s*\d+\s+([^\r\n]+)/i.exec(s);
  const acct = /SERVICE_START_NAME\s*:\s*([^\r\n]+)/i.exec(s);
  const bin = /BINARY_PATH_NAME\s*:\s*([^\r\n]+)/i.exec(s);
  return { startType: start ? start[1].trim() : "", account: acct ? acct[1].trim() : "", binaryPath: bin ? bin[1].trim() : "" };
}

function run(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 5000, windowsHide: true }, (err, stdout) => resolve({ ok: !err, out: String(stdout || "") }));
  });
}

/** Windows service state (read-only sc.exe query/qc). Other systems: { supported: false }. */
export async function serviceInfo(platform = process.platform, exec = run) {
  if (platform !== "win32") return { name: SERVICE_NAME, supported: false, state: "", startType: "", account: "" };
  const q = await exec("sc.exe", ["query", SERVICE_NAME]);
  const c = await exec("sc.exe", ["qc", SERVICE_NAME]);
  const state = q.ok ? parseScQuery(q.out) : "NOT INSTALLED";
  return { name: SERVICE_NAME, supported: true, state: state || "UNKNOWN", ...parseScQc(c.ok ? c.out : "") };
}

/** Size of a folder in bytes (stops after `limit` files; unreadable parts are skipped). */
export function folderSize(dir, limit = 200000) {
  let total = 0, files = 0, partial = false;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let list;
    try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { partial = true; continue; }
    for (const e of list) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else { try { total += fs.statSync(p).size; } catch { partial = true; } if (++files >= limit) return { bytes: total, partial: true }; }
    }
  }
  return { bytes: total, partial };
}

/** Copies summary from the list shown on the Backup screen. */
export function copiesSummary(copies, { keep, folder, state }) {
  const rows = (copies || []).slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return {
    folder,
    count: rows.length,
    totalBytes: rows.reduce((n, r) => n + (Number(r.size) || 0), 0),
    latest: rows.slice(0, 5).map(({ name, size, at }) => ({ name, size, at })),
    keep: Number(keep) || 4,
    lastAt: state?.copyLastAt || "",
    lastOk: typeof state?.copyLastOk === "boolean" ? state.copyLastOk : null,
    lastError: state?.copyLastError || "",
    lastFile: state?.copyLastFile || "",
  };
}

export const NATIVE_DEFAULT_PORT = DEFAULT_PORT;
export { SERVICE_NAME };
