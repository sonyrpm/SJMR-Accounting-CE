import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import {
  AlreadyRunningError,
  LOCK_NAME,
  acquireInstanceLock,
  findExistingBooksPort,
  instanceLockAddress,
  lockIsHeld,
} from "../desktop/instance-lock.mjs";

const sockets = [];
function tmpAddr() {
  const dir = mkdtempSync(join(tmpdir(), "sjmr-lock-"));
  const addr = join(dir, "engine.sock");
  sockets.push(dir);
  return addr;
}

after(() => {
  for (const dir of sockets) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
});

describe("instanceLockAddress", () => {
  it("uses a Windows named pipe so two install folders share one lock", () => {
    assert.equal(instanceLockAddress("win32", "/tmp"), `\\\\.\\pipe\\${LOCK_NAME}`);
  });

  it("uses a temp socket on Linux/mac for tests and non-Windows packs", () => {
    assert.equal(instanceLockAddress("linux", "/tmp"), `/tmp/${LOCK_NAME}.sock`);
  });
});

// Probe the OS independently so a product lock regression still fails these tests.
const unixSocketsSupported = await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once("error", (err) => err.code === "EPERM" ? resolve(false) : reject(err));
  probe.listen(tmpAddr(), () => probe.close(() => resolve(true)));
});

describe("acquireInstanceLock", () => {
  it("lets the first engine in and refuses the second", { skip: !unixSocketsSupported && "Environment denies Unix socket listen (EPERM)" }, async () => {
    const addr = tmpAddr();
    const first = await acquireInstanceLock(addr);
    assert.equal(await lockIsHeld(addr), true);
    await assert.rejects(() => acquireInstanceLock(addr), (err) => {
      assert.equal(err instanceof AlreadyRunningError, true);
      assert.equal(err.code, "ALREADY_RUNNING");
      return true;
    });
    await first.release();
    assert.equal(await lockIsHeld(addr), false);
    const second = await acquireInstanceLock(addr);
    await second.release();
  });

  it("only one of two concurrent acquires wins", { skip: !unixSocketsSupported && "Environment denies Unix socket listen (EPERM)" }, async () => {
    const addr = tmpAddr();
    const results = await Promise.allSettled([acquireInstanceLock(addr), acquireInstanceLock(addr)]);
    try {
      const ok = results.filter((r) => r.status === "fulfilled");
      const bad = results.filter((r) => r.status === "rejected");
      assert.equal(ok.length, 1);
      assert.equal(bad.length, 1);
      assert.equal(bad[0].reason.code, "ALREADY_RUNNING");
    } finally {
      for (const r of results) {
        if (r.status === "fulfilled") await r.value.release();
      }
    }
  });
});

describe("findExistingBooksPort", () => {
  it("recognises an already-open SJMR books engine", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/sjmr-desktop.json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ installed: true, name: "SJMR Accounting", lan: true }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    try {
      assert.equal(await findExistingBooksPort(port, 1), port);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("returns 0 when nothing is serving the books", async () => {
    const server = http.createServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    try {
      assert.equal(await findExistingBooksPort(port, 1), 0);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
