// Fix 229: a flush refused on a read-only handle (Windows EPERM / EBUSY) is not a disk failure; a writable handle still stops saving.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { diskStopReason, diskStopped, installFlushHook, resetFlushState } from "./books-flush.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, p), "utf8");

class ErrnoError extends Error {
  constructor(errno) {
    super(`errno ${errno}`);
    this.errno = errno;
  }
}

function hook() {
  const ops = {};
  const FS = { filesystems: { NODEFS: { stream_ops: ops } }, isFile: () => true, ErrnoError };
  assert.equal(installFlushHook({ FS }), true);
  return ops.fsync;
}

test("a refused flush on a read-only handle is skipped, on a writable handle it stops saving", () => {
  const real = fs.fsyncSync;
  try {
    fs.fsyncSync = () => {
      const err = new Error("EPERM: operation not permitted, fsync");
      err.code = "EPERM";
      throw err;
    };
    resetFlushState();
    const fsync = hook();
    assert.equal(fsync({ node: { mode: 0 }, nfd: 9, flags: 0 }), 0, "read-only handle: nothing to lose");
    assert.equal(diskStopped(), false);
    assert.throws(() => fsync({ node: { mode: 0 }, nfd: 9, flags: 2 }), ErrnoError, "writable handle: stop");
    assert.equal(diskStopped(), true);
    assert.equal(diskStopReason(), "EPERM", "the code is kept so a stop can be diagnosed");
    resetFlushState();
    fs.fsyncSync = () => {
      const err = new Error("EIO");
      err.code = "EIO";
      throw err;
    };
    assert.throws(() => fsync({ node: { mode: 0 }, nfd: 9, flags: 0 }), ErrnoError, "a real I/O error stops saving even on a read-only handle");
    assert.equal(diskStopped(), true);
  } finally {
    fs.fsyncSync = real;
    resetFlushState();
  }
});
