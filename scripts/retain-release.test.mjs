import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { retainGeneratedPackages } from "./retain-release.mjs";

function seed(dir) {
  writeFileSync(join(dir, "SJMR-Accounting-Setup.exe"), "new-installer");
  writeFileSync(join(dir, "SJMR-Accounting-source.zip"), "source");
  writeFileSync(join(dir, "SJMR-Accounting-Windows.zip"), "staging");
  writeFileSync(join(dir, "SJMR-Accounting-Setup.exe.partial"), "partial");
  writeFileSync(join(dir, "logo.png"), "runtime");
  writeFileSync(join(dir, "Cheque-2026-0004.pdf"), "cheque");
}

test("an unverified build deletes nothing", () => {
  const dir = mkdtempSync(join(tmpdir(), "sjmr-retain-"));
  try {
    seed(dir);
    const removed = retainGeneratedPackages([dir], new Set(["SJMR-Accounting-Setup.exe"]), { verified: false });
    assert.deepEqual(removed, []);
    assert.equal(existsSync(join(dir, "SJMR-Accounting-Windows.zip")), true);
    assert.equal(existsSync(join(dir, "logo.png")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a verified installer keeps the matching packages and runtime files", () => {
  const dir = mkdtempSync(join(tmpdir(), "sjmr-retain-"));
  try {
    seed(dir);
    const removed = retainGeneratedPackages(
      [dir],
      new Set(["SJMR-Accounting-Setup.exe", "SJMR-Accounting-source.zip"]),
      { verified: true },
    );
    const names = removed.map((row) => row.path.split("/").pop()).sort();
    assert.deepEqual(names, ["SJMR-Accounting-Setup.exe.partial", "SJMR-Accounting-Windows.zip"]);
    assert.equal(existsSync(join(dir, "SJMR-Accounting-Setup.exe")), true);
    assert.equal(existsSync(join(dir, "SJMR-Accounting-source.zip")), true);
    assert.equal(existsSync(join(dir, "logo.png")), true);
    assert.equal(existsSync(join(dir, "Cheque-2026-0004.pdf")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("retain twice leaves only the newest dated installer and the source zip", () => {
  const dir = mkdtempSync(join(tmpdir(), "sjmr-retain-"));
  const newest = "SJMR-Accounting-Setup-2026-10-05_10-16.exe";
  try {
    writeFileSync(join(dir, "SJMR-Accounting-Setup.exe"), "old-undated");
    writeFileSync(join(dir, "SJMR-Accounting-Setup-2026-10-05_09-00.exe"), "older");
    writeFileSync(join(dir, newest), "newest");
    writeFileSync(join(dir, "SJMR-Accounting-Build-2026-10-05_09-00.txt"), "old-note");
    writeFileSync(join(dir, "SJMR-Accounting-Build-2026-10-05_10-16.txt"), "new-note");
    writeFileSync(join(dir, "SJMR-Accounting-source.zip"), "source");
    writeFileSync(join(dir, "SJMR-Accounting-Windows.zip"), "staging");
    writeFileSync(join(dir, "SJMR-Accounting-Setup.exe.partial"), "partial");
    writeFileSync(join(dir, "logo.png"), "runtime");
    writeFileSync(join(dir, "Cheque-2026-0004.pdf"), "cheque");
    writeFileSync(join(dir, "notes.txt"), "keep");
    const keep = new Set([newest, "SJMR-Accounting-source.zip"]);
    retainGeneratedPackages([dir], keep, { verified: true });
    retainGeneratedPackages([dir], keep, { verified: true });
    assert.deepEqual(readdirSync(dir).sort(), [
      "Cheque-2026-0004.pdf",
      "SJMR-Accounting-source.zip",
      newest,
      "logo.png",
      "notes.txt",
    ].sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
