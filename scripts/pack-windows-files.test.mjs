import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const desktop = path.join(root, "desktop");

/** Local modules a server file loads (static import, dynamic import, require). */
function localImports(text) {
  const out = new Set();
  const re = /(?:from\s+|import\(\s*|require\(\s*)["'](\.\/[^"']+)["']/g;
  let m;
  while ((m = re.exec(text))) out.add(m[1].slice(2));
  return [...out];
}

test("every desktop module that run.mjs loads is copied into the installer", () => {
  const pack = fs.readFileSync(path.join(root, "scripts", "pack-windows.mjs"), "utf8");
  const start = pack.indexOf('for (const name of [\n    "START-HERE.txt"');
  assert.ok(start > 0, "copy list not found in pack-windows.mjs");
  const block = pack.slice(start, pack.indexOf("]) {", start));
  const copied = new Set([...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  const missing = [];
  const pending = ["run.mjs"];
  const seen = new Set();
  while (pending.length) {
    const name = pending.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    if (!copied.has(name)) missing.push(name);
    const file = path.join(desktop, name);
    if (!fs.existsSync(file)) continue;
    for (const dep of localImports(fs.readFileSync(file, "utf8"))) {
      if (!dep.includes("/") && /\.(mjs|cjs|js|json)$/.test(dep)) pending.push(dep);
    }
  }
  assert.deepEqual(missing, [], `add to the copy list in scripts/pack-windows.mjs: ${missing.join(", ")}`);
});

test("Fix 113: every desktop module the Electron window loads is in the window's file list of BOTH packers", () => {
  // The real installer build uses the list inside pack-windows.mjs (the default list of pack-electron.mjs is only for its own test),
  // so a module added to one list and not the other passes locally and fails in CI ("Electron application file missing").
  const lists = {
    "pack-windows.mjs": fs.readFileSync(path.join(root, "scripts", "pack-windows.mjs"), "utf8").split("appFiles: [")[1].split("beforeSeal:")[0],
    "pack-electron.mjs": fs.readFileSync(path.join(root, "scripts", "pack-electron.mjs"), "utf8").split("appFiles = [")[1].split("}) {")[0],
  };
  for (const [name, text] of Object.entries(lists)) {
    const to = new Set([...text.matchAll(/\["[^"]+",\s*"([^"]+)"\]/g)].map((m) => m[1]));
    const missing = [];
    const pending = ["main.cjs", "preload.cjs", "window-role.cjs"];
    const from = { "main.cjs": "electron-main.cjs" };
    const seen = new Set();
    while (pending.length) {
      const dest = pending.pop();
      if (seen.has(dest)) continue;
      seen.add(dest);
      if (!to.has(dest)) missing.push(dest);
      const src = path.join(desktop, from[dest] || dest);
      if (!fs.existsSync(src)) continue;
      for (const dep of localImports(fs.readFileSync(src, "utf8"))) {
        if (!dep.includes("/") && /\.(mjs|cjs)$/.test(dep)) pending.push(dep);
      }
    }
    assert.deepEqual(missing, [], `${name}: add to the Electron window list: ${missing.join(", ")}`);
  }
});
