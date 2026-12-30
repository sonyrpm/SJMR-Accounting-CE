// CE Fix 5: memory. No second database on the main PC.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const ROOT = path.join(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

test("the page code starts its empty preview database only where there is no main PC program", () => {
  // the real module, in its own process: the import alone starts (or does not start) the engine
  const run = (mark) => {
    // plain Node has no bundler, so the preview stops at its migrations, after its engine has started
    const code = `process.on('unhandledRejection',()=>{});const made=[];const M=WebAssembly.Memory;WebAssembly.Memory=new Proxy(M,{construct(t,a){made.push(1);return Reflect.construct(t,a)}});${mark}`
      + `const db=await import('./src/lib/db.ts');await db.ensureDbReady().catch(()=>{});await new Promise(r=>setTimeout(r,300));console.log('engines '+made.length);process.exit(0)`;
    const r = spawnSync(process.execPath, ["--experimental-strip-types", "--import", "./scripts/test-alias.mjs", "--input-type=module", "-e", code], { cwd: ROOT, encoding: "utf8", timeout: 60_000, env: { ...process.env, DATABASE_URL: "" } });
    return Number((/engines (\d+)/.exec(r.stdout) || [0, NaN])[1]);
  };
  assert.equal(run("globalThis.__SJMR_MAIN_PC__=true;"), 0, "installed main PC program");
  assert.ok(run("") >= 1, "the web preview keeps its database");
  const main = read("desktop/run.mjs");
  assert.ok(main.indexOf("globalThis.__SJMR_MAIN_PC__ = true") > 0 && main.indexOf("globalThis.__SJMR_MAIN_PC__ = true") < main.indexOf('"__server.func", "index.mjs"'), "set before the page code is loaded");
});
