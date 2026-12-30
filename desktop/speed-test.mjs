// Fix 302: the routes behind Settings > UI Settings > Network speed test. They only move bytes and time one trivial books read; they change nothing.
//   GET  /__desktop/speed-ping[?db=1]   small answer; with db=1 it also times `select 1` on the books (is the main PC itself busy?)
//   GET  /__desktop/speed-down?kb=N     N KB of bytes that do not compress (N 1 to 4096)
//   POST /__desktop/speed-up            reads the body (up to 8 MB), says how many bytes arrived
// Every answer carries a Server-Timing header with the time the main PC spent, so the window can split "network" from "main PC".
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const SPEED_PATHS = ["/__desktop/speed-ping", "/__desktop/speed-down", "/__desktop/speed-up"];
export const MAX_DOWN_KB = 4096;
export const MAX_UP_BYTES = 8 * 1024 * 1024;

const FILL = crypto.randomBytes(64 * 1024);

export function clampKb(raw) {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(MAX_DOWN_KB, n);
}

const PEER_FILE_MAX_AGE_MS = 30_000;

/** Where the VPN helper writes the route of every device (Fix 303). Next to the VPN settings file of this PC. */
export function peerPathsFile(env = process.env) {
  const cfg = String(env.SJMR_VPN_CONFIG || "");
  return cfg ? path.join(path.dirname(cfg), "vpn-host", "peer-paths.json") : "";
}

const isTailnetAddress = (ip) => {
  const parts = String(ip || "").split(".").map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
};

/** The way the calling device reaches this PC: local (this PC), lan, direct / relay over the VPN, or unknown. Never throws. */
export function pathOfCaller(ip, file, now = Date.now()) {
  const addr = String(ip || "").replace(/^::ffff:/, "");
  if (!addr || addr === "127.0.0.1" || addr === "::1") return { kind: "local" };
  if (!isTailnetAddress(addr)) return { kind: "lan" };
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || now - Number(raw.at || 0) > PEER_FILE_MAX_AGE_MS) return { kind: "unknown" };
    const row = (Array.isArray(raw.peers) ? raw.peers : []).find((p) => p && p.ip === addr);
    if (!row) return { kind: "unknown" };
    const kind = ["direct", "relay", "idle", "offline"].includes(row.kind) ? row.kind : "unknown";
    return { kind, ...(row.relay ? { relay: String(row.relay).slice(0, 40) } : {}) };
  } catch {
    return { kind: "unknown" };
  }
}

function head(res, type) {
  res.statusCode = 200;
  res.setHeader("content-type", type);
  res.setHeader("cache-control", "no-store");
}

const timing = (parts) => Object.entries(parts).map(([k, v]) => `${k};dur=${Number(v).toFixed(1)}`).join(", ");

/** Returns true when the request was one of the speed routes (and has been answered). `booksQuery` is optional. */
export async function handleSpeedRoute(req, res, url, method, deps = {}) {
  if (!SPEED_PATHS.includes(url.pathname)) return false;
  const started = process.hrtime.bigint();
  const ms = () => Number(process.hrtime.bigint() - started) / 1e6;
  if (url.pathname === "/__desktop/speed-ping" && method === "GET") {
    let dbMs = -1;
    if (url.searchParams.get("db") === "1" && typeof deps.booksQuery === "function") {
      const t = process.hrtime.bigint();
      try {
        await deps.booksQuery("select 1", []);
        dbMs = Number(process.hrtime.bigint() - t) / 1e6;
      } catch {
        dbMs = -1;
      }
    }
    head(res, "application/json; charset=utf-8");
    res.setHeader("server-timing", timing({ app: ms(), ...(dbMs >= 0 ? { db: dbMs } : {}) }));
    const route = pathOfCaller(deps.callerIp, deps.peerFile || peerPathsFile());
    res.end(JSON.stringify({ ok: true, dbMs: dbMs >= 0 ? Math.round(dbMs * 10) / 10 : null, path: route }));
    return true;
  }
  if (url.pathname === "/__desktop/speed-down" && method === "GET") {
    const total = clampKb(url.searchParams.get("kb")) * 1024;
    head(res, "application/octet-stream");
    res.setHeader("content-length", String(total));
    res.setHeader("server-timing", timing({ app: ms() }));
    let sent = 0;
    const pump = () => {
      while (sent < total) {
        const part = Math.min(FILL.length, total - sent);
        sent += part;
        if (!res.write(part === FILL.length ? FILL : FILL.subarray(0, part))) {
          res.once("drain", pump);
          return;
        }
      }
      res.end();
    };
    pump();
    return true;
  }
  if (url.pathname === "/__desktop/speed-up" && method === "POST") {
    let bytes = 0;
    let tooBig = false;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > MAX_UP_BYTES) {
        tooBig = true;
        break;
      }
    }
    head(res, "application/json; charset=utf-8");
    res.statusCode = tooBig ? 413 : 200;
    res.setHeader("server-timing", timing({ app: ms() }));
    res.end(JSON.stringify({ ok: !tooBig, bytes }));
    return true;
  }
  res.statusCode = 405;
  res.end("Method not allowed");
  return true;
}
