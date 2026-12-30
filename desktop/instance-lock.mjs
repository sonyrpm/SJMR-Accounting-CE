import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

/** Machine-wide name. Two install folders still share this lock. */
export const LOCK_NAME = "SJMR-Accounting-books";

export class AlreadyRunningError extends Error {
  constructor(message = "SJMR Accounting is already running on this PC.") {
    super(message);
    this.name = "AlreadyRunningError";
    this.code = "ALREADY_RUNNING";
  }
}

export function instanceLockAddress(platform = process.platform, tmp = os.tmpdir()) {
  if (platform === "win32") return `\\\\.\\pipe\\${LOCK_NAME}`;
  return path.join(tmp, `${LOCK_NAME}.sock`);
}

export function isLockBusyError(err) {
  const code = err && err.code;
  return code === "EADDRINUSE" || code === "EEXIST" || code === "EACCES";
}

export function lockIsHeld(address = instanceLockAddress(), timeoutMs = 400) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (held) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.destroy();
      } catch {
        /* ignore */
      }
      resolve(held);
    };
    const sock = net.connect({ path: address });
    const timer = setTimeout(() => done(false), timeoutMs);
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}

function looksLikeOurDesktopJson(body) {
  if (!body || typeof body !== "object") return false;
  if (body.installed === true || body.lan === true) return true;
  const name = String(body.name || "");
  return /sjmr/i.test(name);
}

async function desktopJsonOnPort(port, pathname) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 500);
  try {
    const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
      signal: ac.signal,
      cache: "no-store",
    });
    if (!res.ok) return false;
    return looksLikeOurDesktopJson(await res.json());
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Fix 848: the ports the books try, in order: the usual twelve, then three outside a block Windows may have reserved. */
export function startPorts(basePort, attempts = 12) {
  const near = Array.from({ length: attempts }, (_, i) => basePort + i);
  return [...near, basePort + 1000, basePort + 10000, basePort + 20000].filter((p) => p > 0 && p < 65536);
}

/** Returns the port of an already-running books engine, or 0. */
export async function findExistingBooksPort(basePort, attempts = 12) {
  const start = Number(basePort) || 0;
  if (!start) return 0;
  const paths = ["/sjmr-desktop.json"];
  for (let i = 0; i < attempts; i += 1) {
    const port = start + i;
    for (const pathname of paths) {
      if (await desktopJsonOnPort(port, pathname)) return port;
    }
  }
  return 0;
}

function listenLock(address) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    const onError = (err) => {
      server.off("error", onError);
      try {
        server.close();
      } catch {
        /* ignore */
      }
      reject(err);
    };
    server.on("error", onError);
    server.listen({ path: address, exclusive: true }, () => {
      server.off("error", onError);
      resolve({
        address,
        server,
        async release() {
          await new Promise((res) => {
            server.close(() => res());
          });
          if (process.platform !== "win32") {
            try {
              fs.unlinkSync(address);
            } catch {
              /* ignore */
            }
          }
        },
      });
    });
  });
}

function unlinkStale(address) {
  if (process.platform === "win32") return;
  try {
    fs.unlinkSync(address);
  } catch {
    /* ignore */
  }
}

export async function acquireInstanceLock(address = instanceLockAddress()) {
  try {
    return await listenLock(address);
  } catch (err) {
    if (!isLockBusyError(err)) throw err;
    if (await lockIsHeld(address)) throw new AlreadyRunningError();
    unlinkStale(address);
    try {
      return await listenLock(address);
    } catch (err2) {
      if (isLockBusyError(err2) || (await lockIsHeld(address))) throw new AlreadyRunningError();
      throw err2;
    }
  }
}
