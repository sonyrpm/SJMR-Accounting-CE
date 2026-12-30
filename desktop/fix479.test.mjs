// Fix 479: a program file rewritten in place with the same size inside one file-time tick kept its old gzip (cache keyed on
// size + mtime only). That was the fix283 flake, and a real stale-file risk after an in-place update. Now an entry whose file
// time is not clearly older than its last check is confirmed by a content hash first.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import zlib from "node:zlib";
import { gzippedStatic } from "./http-compress.mjs";

const req = { headers: { "accept-encoding": "gzip" } };

function withDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-fix479-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("same size, same mtime, new content: the new content is sent", () => withDir((dir) => {
  const js = path.join(dir, "app.js");
  const tick = 1_790_000_000; // a fixed whole second, so both writes carry exactly the same mtime
  fs.writeFileSync(js, "export const a = 1;\n".repeat(2000));
  fs.utimesSync(js, tick, tick);
  const before = fs.statSync(js);
  const one = gzippedStatic(req, js, ".js");
  assert.ok(one);
  fs.writeFileSync(js, "export const b = 2;\n".repeat(2000));
  fs.utimesSync(js, tick, tick); // the coarse clock case: size and mtime exactly as before
  assert.equal(fs.statSync(js).size, before.size);
  assert.equal(fs.statSync(js).mtimeMs, before.mtimeMs);
  const two = gzippedStatic(req, js, ".js");
  assert.equal(zlib.gunzipSync(two.packed).toString(), "export const b = 2;\n".repeat(2000));
}));

test("an unchanged file is not compressed again, recent or settled", () => withDir((dir) => {
  const js = path.join(dir, "app.js");
  fs.writeFileSync(js, "export const a = 1;\n".repeat(2000));
  const one = gzippedStatic(req, js, ".js");
  assert.equal(gzippedStatic(req, js, ".js").packed, one.packed, "recent file: confirmed by hash, same gzip");
  const later = Date.now() + 60_000;
  assert.equal(gzippedStatic(req, js, ".js", later).packed, one.packed);
  assert.equal(gzippedStatic(req, js, ".js", later + 1).packed, one.packed, "settled file: served from memory");
}));

test("rapid same-size rewrites under load always serve the latest content", () => withDir((dir) => {
  const js = path.join(dir, "app.js");
  for (let i = 0; i < 300; i += 1) {
    const text = `export const v = ${String(i % 10)};\n`.repeat(2000);
    fs.writeFileSync(js, text);
    assert.equal(zlib.gunzipSync(gzippedStatic(req, js, ".js").packed).toString(), text, `round ${i}`);
  }
}));
