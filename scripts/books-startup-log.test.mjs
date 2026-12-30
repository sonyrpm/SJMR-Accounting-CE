import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, cpSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("the windows pack copies the desktop modules run.mjs loads", () => {
  const pack = readFileSync(join(ROOT, "scripts", "pack-windows.mjs"), "utf8");
  for (const name of ["superadmin-security-store.mjs", "attempt-lock.mjs"]) {
    assert.match(pack, new RegExp(`"${name}"`));
  }
  assert.match(pack, /assertPackedRuntime\(OUT_DIR\)/);
  const main = readFileSync(join(ROOT, "desktop", "electron-main.cjs"), "utf8");
  assert.match(main, /books-startup\.log/);
  assert.doesNotMatch(main, /stdio:\s*"ignore"/);
});

test("a books-service crash is written to the startup log", () => {
  const dir = mkdtempSync(join(tmpdir(), "sjmr-start-"));
  const log = join(dir, "books-startup.log");
  const fd = openSync(log, "a");
  try {
    const child = spawnSync(process.execPath, ["-e", "console.error('ERR_MODULE_NOT_FOUND superadmin-security-store.mjs')"], {
      stdio: ["ignore", fd, fd],
    });
    assert.equal(child.status, 0);
  } finally {
    closeSync(fd);
  }
  assert.match(readFileSync(log, "utf8"), /superadmin-security-store\.mjs/);
  rmSync(dir, { recursive: true, force: true });
});
