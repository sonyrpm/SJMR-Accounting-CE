import { copyFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const NAMES = ["pglite.data", "pglite.wasm", "initdb.wasm"];

/** Place PGLite's data and wasm files beside the Nitro server bundle. */
export function copyPgliteBundleAssets(root = ROOT) {
  const destDir = join(root, ".vercel", "output", "functions", "__server.func", "_libs");
  if (!existsSync(destDir)) return { copied: [] };
  const srcDir = join(root, "node_modules", "@electric-sql", "pglite", "dist");
  const copied = [];
  for (const name of NAMES) {
    const src = join(srcDir, name);
    if (!existsSync(src)) throw new Error(`PGLite runtime file missing: ${name}`);
    copyFileSync(src, join(destDir, name));
    copied.push(name);
  }
  return { copied };
}
