// Audit item 9: scripts/test-all.mjs runs every part even when an earlier part failed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const tool = path.resolve("scripts/test-all.mjs");
function project(parts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "testall-"));
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ scripts: { "test:parts": parts } }));
  return dir;
}
const run = (dir, ...args) => spawnSync(process.execPath, [tool, ...args], { cwd: dir, encoding: "utf8" });

test("a failing first part does not stop the second part, and the exit code is 1", () => {
  const dir = project(`node -e "process.exit(3)" && node -e "console.log('SECOND_RAN')"`);
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /SECOND_RAN/);
  assert.match(r.stdout, /part 1: FAIL \(exit 3/);
  assert.match(r.stdout, /part 2: PASS/);
  assert.match(r.stdout, /1 of 2 part\(s\) FAILED: 1/);
});

test("all parts passing gives exit 0", () => {
  const dir = project(`node -e "0" && node -e "0"`);
  const r = run(dir);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /all 2 part\(s\) passed/);
});

test("a part number selects only that part", () => {
  const dir = project(`node -e "console.log('ONE')" && node -e "console.log('TWO')"`);
  const r = run(dir, "2");
  assert.match(r.stdout, /TWO/);
  assert.doesNotMatch(r.stdout, /ONE/);
});

test("package.json: npm test runs test-all and the list lives in test:parts; the readers use it", () => {
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  assert.equal(pkg.scripts.test, "node scripts/test-all.mjs");
  assert.match(pkg.scripts["test:parts"], /^node --import \.\/scripts\/test-alias\.mjs --test .* && node /);
  assert.ok(pkg.scripts["test:parts"].split(" && ").length >= 2);
});

test("the runner comment names only scripts that exist", () => {
  const comment = fs.readFileSync("scripts/test-all.mjs", "utf8").split("\n").filter((l) => l.startsWith("//")).join("\n");
  const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
  for (const m of comment.matchAll(/npm run ([\w:-]+)/g)) assert.ok(pkg.scripts[m[1]], `npm run ${m[1]} exists`);
  for (const m of comment.matchAll(/node (tools\/[\w./-]+)/g)) assert.ok(fs.existsSync(m[1]), `${m[1]} exists`);
});
