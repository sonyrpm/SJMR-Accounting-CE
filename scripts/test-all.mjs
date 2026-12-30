// Audit item 9: `npm test` runs EVERY part of the test list, also after a part failed, then prints one summary.
// Before, the two halves were joined with && : a failure in the first half (for example the Android Java tests) stopped the run and
// the second half never started, so a single bad test hid hundreds of results.
// The parts are the ' && ' pieces of scripts["test:parts"] in package.json (kept in that one place; tools read it from there).
// Exit code: 0 when every part passed, 1 when any part failed. Run one part only with: node scripts/test-all.mjs 2
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const list = pkg.scripts?.["test:parts"];
if (!list) { console.error("package.json has no scripts.test:parts"); process.exit(2); }
const parts = list.split(" && ").map((p) => p.trim()).filter(Boolean);
const only = process.argv.slice(2).filter((a) => /^\d+$/.test(a)).map(Number); // node scripts/test-all.mjs 2 = only the second part

const rows = [];
parts.forEach((cmd, i) => {
  const n = i + 1;
  if (only.length && !only.includes(n)) return;
  console.log(`\n==== test part ${n} of ${parts.length}: ${cmd.slice(0, 110)}${cmd.length > 110 ? " ..." : ""}\n`);
  const t0 = Date.now();
  const r = spawnSync(cmd, { shell: true, stdio: "inherit", cwd: root, env: process.env });
  const code = r.status === null ? (r.signal ? `signal ${r.signal}` : "no exit code") : r.status;
  rows.push({ n, code, ok: r.status === 0, secs: Math.round((Date.now() - t0) / 1000) });
});

console.log("\n==== summary of the test parts ====");
for (const r of rows) console.log(`part ${r.n}: ${r.ok ? "PASS" : "FAIL"} (exit ${r.code}, ${r.secs} s)`);
const failed = rows.filter((r) => !r.ok);
console.log(failed.length ? `${failed.length} of ${rows.length} part(s) FAILED: ${failed.map((r) => r.n).join(", ")}` : `all ${rows.length} part(s) passed`);
process.exit(failed.length ? 1 : 0);
