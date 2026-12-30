import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { NodeFS } from "@electric-sql/pglite/nodefs";
import {
  baselineFiles,
  baselineMarker,
  confirmFlush,
  diskStopped,
  flushCounts,
  installFlushHook,
  mountBooks,
  resetFlushCounts,
  resetFlushState,
  sqlChangesBooks,
  writeBaselineMarker,
} from "./books-flush.mjs";

const root = path.join(os.tmpdir(), "sjmr-flush-tests");
if (process.argv[2] !== "child-fault") {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root, { recursive: true });
}

function dir(name) {
  const folder = fs.mkdtempSync(path.join(root, name));
  return folder;
}

if (process.argv[2] === "child-fault") {
  const mode = process.argv[3];
  const folder = process.argv[4];
  const realWrite = fs.writeSync;
  const realRead = fs.readSync;
  const realFsync = fs.fsyncSync;
  const dirty = new Map();
  const arm = () => {
    fs.writeSync = function (fd, buf, off, len, pos) {
      if (typeof buf === "string" || typeof pos !== "number") return realWrite(fd, buf, off, len, pos);
      const data = Buffer.from(buf.buffer, buf.byteOffset + off, len);
      if (!dirty.has(fd)) dirty.set(fd, []);
      dirty.get(fd).push({ pos, data });
      return len;
    };
    fs.readSync = function (fd, buffer, offset, length, position) {
      if (typeof position !== "number") return realRead(fd, buffer, offset, length, position);
      let n = 0;
      try {
        n = realRead(fd, buffer, offset, length, position);
      } catch (err) {
        if (!err || err.code !== "EOF") throw err;
      }
      const view = Buffer.from(buffer.buffer, buffer.byteOffset + offset, length);
      let end = position + n;
      for (const op of dirty.get(fd) || []) {
        const start = Math.max(position, op.pos);
        const stop = Math.min(position + length, op.pos + op.data.length);
        if (start < stop) op.data.copy(view, start - position, start - op.pos, stop - op.pos);
        end = Math.max(end, Math.min(position + length, op.pos + op.data.length));
      }
      return Math.max(n, end - position);
    };
    fs.fsyncSync = function (fd) {
      for (const op of dirty.get(fd) || []) realWrite(fd, op.data, 0, op.data.length, op.pos);
      dirty.set(fd, []);
      return realFsync(fd);
    };
  };
  const db = mountBooks(PGlite, NodeFS, folder, { flushOff: mode !== "flush" });
  await db.waitReady;
  arm();
  await db.exec("insert into kept values (42);");
  dirty.clear();
  fs.writeSync = realWrite;
  fs.readSync = realRead;
  fs.fsyncSync = realFsync;
  console.log("CHILD-DONE");
  process.exit(0);
}

// The pinned version. A new PGlite changes the filesystem code the flush hook patches, so this line is changed only after the
// dependency-check workflow ("pglite_version") and the real-disk tests passed. The workflow sets SJMR_PGLITE_TRY to the version it
// tries, so that run checks the hook against the new engine instead of failing on this pin.
const PGLITE_PINNED = "0.5.17";
test("PGlite stays on the pinned version so the flush hook is re-checked if it changes", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../node_modules/@electric-sql/pglite/package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, process.env.SJMR_PGLITE_TRY || PGLITE_PINNED);
});

test("the flush is installed wherever the engine keeps its folder layer, and is refused when it is nowhere (Fix 933)", () => {
  const older = { FS: { filesystems: { NODEFS: { stream_ops: {} } } } };
  const newer = { FS: {}, NODEFS: { stream_ops: {} } };
  assert.equal(installFlushHook(older), true);
  assert.equal(typeof older.FS.filesystems.NODEFS.stream_ops.fsync, "function");
  assert.equal(installFlushHook(newer), true);
  assert.equal(typeof newer.NODEFS.stream_ops.fsync, "function");
  assert.equal(installFlushHook({ FS: { filesystems: {} } }), false);
});

test("a folder flush is not a disk failure, and a file flush error stops saves", () => {
  resetFlushState();
  const mod = {
    FS: {
      isFile: (mode) => mode === 1,
      filesystems: { NODEFS: { stream_ops: {} } },
      ErrnoError: class extends Error {
        constructor(code) {
          super(`errno ${code}`);
          this.errno = code;
        }
      },
    },
  };
  assert.equal(installFlushHook(mod), true);
  assert.equal(mod.FS.filesystems.NODEFS.stream_ops.fsync({ node: { mode: 2 } }), 0);
  assert.equal(diskStopped(), false);
  assert.equal(flushCounts().dirFlushes, 1);
  const real = fs.fsyncSync;
  fs.fsyncSync = () => {
    const err = new Error("full");
    err.code = "ENOSPC";
    throw err;
  };
  try {
    assert.throws(() => mod.FS.filesystems.NODEFS.stream_ops.fsync({ node: { mode: 1 }, nfd: 4 }), (err) => err instanceof mod.FS.ErrnoError);
  } finally {
    fs.fsyncSync = real;
  }
  assert.equal(diskStopped(), true);
  assert.equal(sqlChangesBooks("select 1"), false);
  assert.equal(sqlChangesBooks("insert into kept values (1)"), true);
});

test("start-up flush is on before the books are used, and a save flushes before it finishes", async () => {
  resetFlushState();
  const folder = dir("open-");
  const order = [];
  const real = fs.fsyncSync;
  fs.fsyncSync = (fd) => {
    order.push("fsync");
    return real(fd);
  };
  try {
    const db = mountBooks(PGlite, NodeFS, folder, {});
    await db.waitReady;
    const check = await confirmFlush(db);
    assert.equal(check.ok, true, JSON.stringify(check));
    const errno = new db.Module.FS.ErrnoError(29);
    assert.equal(errno.errno, 29);
    assert.equal(errno.name, "ErrnoError");
    assert.ok(check.fileFlushes > 0);
    order.length = 0;
    let settled = false;
    const pending = db.exec("create table kept(id int primary key); insert into kept values (7);").then(() => {
      settled = true;
    });
    await pending;
    assert.equal(settled, true);
    assert.ok(order.includes("fsync"));
    const again = await db.query("select id from kept");
    assert.equal(Number(again.rows[0].id), 7);
    await db.exec("checkpoint");
    assert.equal(diskStopped(), false);
    await db.close();
  } finally {
    fs.fsyncSync = real;
    resetFlushCounts();
  }
});

test("baseline flushes the files and writes its marker last; a file in use is skipped", async () => {
  const folder = dir("base-");
  fs.writeFileSync(path.join(folder, "page"), "old");
  const first = baselineFiles(folder);
  assert.equal(first.flushed, 1);
  assert.equal(first.skipped, 0);
  const marker = baselineMarker(folder);
  assert.equal(fs.existsSync(marker), false);
  writeBaselineMarker(marker);
  assert.equal(fs.existsSync(marker), true);
  const held = fs.openSync(path.join(folder, "page"), "r+");
  try {
    const again = baselineFiles(folder);
    assert.ok(again.skipped >= 1 || again.flushed >= 1);
    assert.equal(diskStopped(), false);
  } finally {
    fs.closeSync(held);
  }
});

test("the protection card shows the disk line, and flushOff is kept when settings are saved", () => {
  const card = fs.readFileSync(new URL("../src/components/books-protection-card.tsx", import.meta.url), "utf8");
  assert.match(card, /Disk safety: ON/);
  assert.match(card, /UNSAFE MODE/);
  assert.match(card, /STOPPED: disk write failed, restart SJMR/);
  const src = fs.readFileSync(new URL("./books-protection.mjs", import.meta.url), "utf8");
  assert.match(src, /flushOff: false/);
  assert.match(src, /flushOff: flag\(src\.flushOff/);
  const open = fs.readFileSync(new URL("./books-server.mjs", import.meta.url), "utf8");
  assert.match(open, /books flush=OFF \(UNSAFE: power cut may damage books\)/);
  assert.match(open, /createEngine\(\{ \.\.\.engineOptions, dir: chosen, flushOff \}/);
  assert.doesNotMatch(open, /new PGlite\(\{ fs: new NodeFS\(chosen\) \}\)/);
});

test("a save survives a crash that drops anything not flushed; the old engine does not", async () => {
  async function once(mode) {
    const folder = dir(`${mode}-`);
    const setup = mountBooks(PGlite, NodeFS, folder, { flushOff: mode !== "flush" });
    await setup.waitReady;
    await setup.exec("create table kept(id int primary key);");
    await setup.close();
    const child = spawn(process.execPath, [new URL("./books-flush.test.mjs", import.meta.url).pathname, "child-fault", mode, folder], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const done = new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolve("timeout");
      }, 60000);
      child.stdout.on("data", (b) => {
        out += b.toString();
      });
      child.stderr.on("data", (b) => {
        err += b.toString();
      });
      child.on("exit", () => {
        clearTimeout(timer);
        resolve("exit");
      });
    });
    const how = await done;
    assert.equal(how, "exit", err.slice(-300));
    assert.match(out, /CHILD-DONE/);
    resetFlushCounts();
    const db = mountBooks(PGlite, NodeFS, folder, {});
    await db.waitReady;
    const rows = (await db.query("select id from kept")).rows;
    await db.close();
    return rows.map((row) => Number(row.id));
  }
  const flushed = await once("flush");
  assert.deepEqual(flushed, [42]);
  const stock = await once("stock");
  assert.deepEqual(stock, []);
});
