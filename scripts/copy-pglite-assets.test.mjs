import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { copyPgliteBundleAssets } from "./copy-pglite-assets.mjs";

test("PGLite data and wasm are copied beside the server bundle", () => {
  const root = mkdtempSync(join(tmpdir(), "sjmr-pglite-"));
  try {
    assert.deepEqual(copyPgliteBundleAssets(root), { copied: [] });
    const dest = join(root, ".vercel", "output", "functions", "__server.func", "_libs");
    const src = join(root, "node_modules", "@electric-sql", "pglite", "dist");
    mkdirSync(dest, { recursive: true });
    mkdirSync(src, { recursive: true });
    for (const name of ["pglite.data", "pglite.wasm", "initdb.wasm"]) writeFileSync(join(src, name), name);
    assert.deepEqual(copyPgliteBundleAssets(root).copied, ["pglite.data", "pglite.wasm", "initdb.wasm"]);
    assert.equal(readFileSync(join(dest, "pglite.data"), "utf8"), "pglite.data");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
