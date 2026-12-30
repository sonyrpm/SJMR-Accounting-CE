// Fix 700: safety copies are written and read in pieces. The files are byte for byte the ones encodeSafetyBackup made, the old
// reader opens the new files, the new reader opens the old files, damage gives the same error, and other requests get turns.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { decodeSafetyBackup, encodeSafetyBackup } from "../desktop/backup-codec.mjs";
import { readSafetyCopy, readSafetyCopyFile, writeSafetyCopyFile } from "../desktop/safety-copy-file.mjs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix700-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const archiveOf = (n) => new Uint8Array(zlib.gzipSync(crypto.randomBytes(n), { level: 0 }));

/** Runs fn with getRandomValues and the clock fixed, so two encoders can be compared byte for byte. */
async function fixed(fn) {
  const real = globalThis.crypto.getRandomValues;
  const iso = Date.prototype.toISOString;
  let n = 0;
  Object.defineProperty(globalThis.crypto, "getRandomValues", { configurable: true, writable: true, value: (a) => { for (let i = 0; i < a.length; i++) a[i] = (n++ * 37 + 11) & 255; return a; } });
  Date.prototype.toISOString = () => "2026-12-12T10:00:00.000Z";
  try { return await fn(); } finally {
    Object.defineProperty(globalThis.crypto, "getRandomValues", { configurable: true, writable: true, value: real });
    Date.prototype.toISOString = iso;
  }
}

for (const [label, size, piece] of [["small, odd size", 1001, 15], ["one piece", 70_000, 3 * 1024 * 1024], ["many pieces", 200_003, 3 * 4099]]) {
  test(`encrypted copy is the same file as encodeSafetyBackup (${label})`, async () => {
    const archive = archiveOf(size);
    const file = path.join(dir, `enc-${size}.sjmr`);
    const old = await fixed(() => encodeSafetyBackup(archive, true));
    await fixed(() => writeSafetyCopyFile(file, archive, true, { piece }));
    assert.deepEqual(new Uint8Array(fs.readFileSync(file)), old, "byte for byte the old file");
    assert.deepEqual(await decodeSafetyBackup(fs.readFileSync(file)), archive, "the old reader opens it");
    assert.deepEqual(new Uint8Array(await readSafetyCopyFile(file, { piece: 4 * 7 })), archive, "the piece reader opens it");
    assert.deepEqual(new Uint8Array(await readSafetyCopy(file)), archive);
  });
}

test("a copy written by the old encoder is read in pieces", async () => {
  const archive = archiveOf(50_000);
  const file = path.join(dir, "old.sjmr");
  fs.writeFileSync(file, await encodeSafetyBackup(archive, true));
  assert.deepEqual(new Uint8Array(await readSafetyCopyFile(file)), archive);
});

test("unencrypted copies stay plain gzip and read back unchanged", async () => {
  const archive = archiveOf(30_000);
  const file = path.join(dir, "plain.gz");
  await writeSafetyCopyFile(file, archive, false, { piece: 999 });
  assert.deepEqual(new Uint8Array(fs.readFileSync(file)), archive);
  assert.deepEqual(new Uint8Array(await readSafetyCopy(file)), archive);
});

test("a changed copy is refused with the same message as before", async () => {
  const archive = archiveOf(20_000);
  const file = path.join(dir, "bad.sjmr");
  await writeSafetyCopyFile(file, archive, true);
  const bytes = fs.readFileSync(file);
  const at = bytes.indexOf('"data":"') + 200;
  bytes[at] = bytes[at] === 65 ? 66 : 65;
  fs.writeFileSync(file, bytes);
  const before = await decodeSafetyBackup(bytes).then(() => "", (e) => e.message);
  assert.ok(before, "the old reader refuses it");
  await assert.rejects(readSafetyCopy(file), (e) => e.message === before);
  fs.writeFileSync(file, "not a copy");
  const other = await decodeSafetyBackup(fs.readFileSync(file)).then(() => "", (e) => e.message);
  await assert.rejects(readSafetyCopy(file), (e) => e.message === other);
});

test("other work gets turns while a large copy is written and read", async () => {
  const archive = archiveOf(8 * 1024 * 1024);
  const file = path.join(dir, "big.sjmr");
  let ticks = 0;
  const timer = setInterval(() => { ticks += 1; }, 0);
  try {
    await writeSafetyCopyFile(file, archive, true, { piece: 3 * 256 * 1024 });
    const written = ticks;
    assert.ok(written >= 5, `timer ran ${written} times during the write`);
    assert.deepEqual(new Uint8Array(await readSafetyCopyFile(file, { piece: 4 * 256 * 1024 })), archive);
    assert.ok(ticks - written >= 5, "timer ran during the read");
  } finally {
    clearInterval(timer);
  }
});

test("the main PC and the native copy use the piece writer and reader; the installer ships the file", () => {
  const server = fs.readFileSync("desktop/books-server.mjs", "utf8");
  const native = fs.readFileSync("desktop/native-backup.mjs", "utf8");
  const pack = fs.readFileSync("scripts/pack-windows.mjs", "utf8");
  assert.match(server, /await writeSafetyCopyFile\(part, await packedBooks\(\), encrypted\)/); // Fix 955
  assert.match(server, /new File\(\[await readSafetyCopy\(file\)\]/);
  assert.doesNotMatch(server, /import \{[^}]*SafetyBackup[^}]*\} from "\.\/backup-codec\.mjs"/);
  assert.match(native, /await writeSafetyCopyFile\(part, /);
  assert.equal((pack.match(/"safety-copy-file\.mjs",/g) || []).length, 2);
});
