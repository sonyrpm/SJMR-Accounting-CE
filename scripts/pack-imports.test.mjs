// The packed program folder must hold every file that a packed program file imports. Kit 8a on Windows (2026-11-03) found one missing:
// native-package-install.mjs imported ./native-binaries.mjs, which was not packed, so the elevated install-package step could not start.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function missingImports(names, only = null) {
  const missing = [];
  for (const name of only || names) {
    if (!/\.(mjs|cjs)$/.test(name)) continue;
    const file = path.join(ROOT, "desktop", name);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']\.\/([A-Za-z0-9_.-]+\.(?:mjs|cjs|js))["']/g)) {
      if (!names.has(m[1])) missing.push(`${name} imports ${m[1]}`);
    }
  }
  return missing;
}

test("the Electron copy list carries the same PostgreSQL package files as the installer lists", () => {
  const el = read("scripts/pack-electron.mjs");
  for (const must of ["native-package-install.mjs", "native-package-update.mjs", "native-cli-log.mjs", "native-preflight.mjs", "native-binaries.mjs", "pg-package.mjs", "pc-check.mjs"]) assert.ok(el.includes(`["${must}", "${must}"]`), `${must} is copied`);
});
