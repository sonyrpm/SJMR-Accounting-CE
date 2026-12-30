// Fix 410: the Windows installer build stopped at "main PC books actions" because Fix 409's desktop/vat-line-switch.mjs
// (imported by books-server.mjs) was not in the packer's program file list. These guards run the packer's own runtime
// check and walk every local import of the packaged desktop entry files, so a new desktop module cannot be left out again.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DESKTOP = path.join(ROOT, "desktop");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

/** Local same-folder modules a desktop file loads: static import, dynamic import or require. */
function localImports(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)["'`]\.\/([A-Za-z0-9_.-]+\.(?:mjs|cjs|js|json))["'`]/g)) out.add(m[1]);
  return [...out];
}

/** Every desktop file reached from the entry file through local imports. */
function reached(entry: string): string[] {
  const seen = new Set<string>();
  const pending = [entry];
  while (pending.length) {
    const name = pending.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    const file = path.join(DESKTOP, name);
    if (!/\.(mjs|cjs|js)$/.test(name) || !fs.existsSync(file)) continue;
    pending.push(...localImports(fs.readFileSync(file, "utf8")));
  }
  return [...seen];
}

function programList(): Set<string> {
  const pack = read("scripts/pack-windows.mjs");
  const start = pack.indexOf("function copyProgramFiles(outDir) {");
  assert.ok(start > 0, "copyProgramFiles in scripts/pack-windows.mjs");
  const block = pack.slice(start, pack.indexOf("]) {", start));
  return new Set([...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
}

function appList(file: string, startMarker: string, endMarker: string): Set<string> {
  const text = read(file);
  const start = text.indexOf(startMarker);
  assert.ok(start > 0, `${startMarker} in ${file}`);
  const block = text.slice(start, text.indexOf(endMarker, start));
  return new Set([...block.matchAll(/\["([^"]+)", "[^"]+"\]/g)].map((m) => m[1]));
}

test("Fix 410: the packer's own runtime check passes (node scripts/pack-windows.mjs --check-runtime)", () => {
  const run = spawnSync(process.execPath, [path.join(ROOT, "scripts", "pack-windows.mjs"), "--check-runtime"], { cwd: ROOT, encoding: "utf8", timeout: 300_000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.match(run.stdout, /every local runtime file is packed and the packed modules load/);
  assert.ok(!fs.existsSync(path.join(ROOT, "dist-pack-check")), "the scratch folder is removed");
});

test("Fix 410: every local module that run.mjs and the books server load is in the program folder list", () => {
  const listed = programList();
  const missing = reached("run.mjs").filter((name) => !listed.has(name));
  assert.deepEqual(missing, [], `add to copyProgramFiles in scripts/pack-windows.mjs: ${missing.join(", ")}`);
  assert.ok(listed.has("vat-line-switch.mjs"), "Fix 409's UAE VAT line switch is packed");
  assert.ok(reached("run.mjs").includes("vat-line-switch.mjs"), "books-server.mjs loads it");
});

test("Fix 410: the installer's runtime check also names the Fix 409 file", () => {
  const pack = read("scripts/pack-windows.mjs");
  const check = pack.slice(pack.indexOf("function assertPackedRuntime"), pack.indexOf("const unique = [...new Set(missing)]"));
  assert.match(check, /"vat-line-switch\.mjs"/);
});

test("Fix 410: the scratch folder of the runtime check is ignored by git", () => {
  assert.match(read(".gitignore"), /^dist-pack-check\/$/m);
});
