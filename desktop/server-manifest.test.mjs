import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { collectServerManifest, verifyServerFiles } = createRequire(import.meta.url)("./server-manifest.cjs");

function sampleDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-manifest-"));
  fs.writeFileSync(path.join(dir, "node.exe"), "node-bytes");
  fs.writeFileSync(path.join(dir, "run.mjs"), "export const books = 1;\n");
  fs.writeFileSync(path.join(dir, "license-public-keys.json"), "{}\n");
  fs.mkdirSync(path.join(dir, "books"));
  fs.writeFileSync(path.join(dir, "books", "secret.txt"), "do-not-hash");
  fs.mkdirSync(path.join(dir, "static"));
  fs.writeFileSync(path.join(dir, "static", "sjmr-desktop.json"), "{\"name\":\"SJMR\"}\n");
  fs.mkdirSync(path.join(dir, "functions"));
  fs.writeFileSync(path.join(dir, "functions", "index.mjs"), "export {};\n");
  return dir;
}

function writeManifest(dir) {
  const manifestPath = path.join(dir, "server-manifest.json");
  fs.writeFileSync(manifestPath, JSON.stringify(collectServerManifest(dir)));
  return manifestPath;
}

test("a good folder passes and data files are not hashed", async () => {
  const dir = sampleDir();
  try {
    const manifest = collectServerManifest(dir);
    assert.equal("books/secret.txt" in manifest.files, false);
    assert.equal(typeof manifest.files["run.mjs"], "string");
    assert.equal(typeof manifest.files["static/sjmr-desktop.json"], "string");
    assert.equal(manifest.files["functions/index.mjs"].includes("\\"), false);
    const verdict = await verifyServerFiles({ appRoot: dir, manifestPath: writeManifest(dir), isPackaged: true });
    assert.equal(verdict.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("one changed byte in run.mjs fails with that path", async () => {
  const dir = sampleDir();
  try {
    const manifestPath = writeManifest(dir);
    const file = path.join(dir, "run.mjs");
    const buf = fs.readFileSync(file);
    buf[0] = buf[0] === 101 ? 102 : 101;
    fs.writeFileSync(file, buf);
    const verdict = await verifyServerFiles({ appRoot: dir, manifestPath, isPackaged: true });
    assert.equal(verdict.ok, false);
    assert.equal(verdict.path, "run.mjs");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing file fails", async () => {
  const dir = sampleDir();
  try {
    const manifestPath = writeManifest(dir);
    fs.rmSync(path.join(dir, "run.mjs"));
    const verdict = await verifyServerFiles({ appRoot: dir, manifestPath, isPackaged: true });
    assert.equal(verdict.ok, false);
    assert.equal(verdict.path, "run.mjs");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("no manifest passes in dev and fails when packaged", async () => {
  const dir = sampleDir();
  try {
    const manifestPath = path.join(dir, "missing-server-manifest.json");
    const dev = await verifyServerFiles({ appRoot: dir, manifestPath, isPackaged: false });
    assert.equal(dev.ok, true);
    const packaged = await verifyServerFiles({ appRoot: dir, manifestPath, isPackaged: true });
    assert.equal(packaged.ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the server file check runs before the books process starts", () => {
  const main = fs.readFileSync(path.join(root, "desktop/electron-main.cjs"), "utf8");
  const start = main.indexOf("async function startServer");
  const spawnAt = main.indexOf("spawn(nodeExe", start);
  // Fix 166: the hashing may start early (beginProgramFileCheck), but startServer must wait for its answer before it spawns the books process.
  assert.ok(main.indexOf("verifyServerFiles(") !== -1);
  const checkAt = main.indexOf("await early.result", start);
  assert.ok(start !== -1 && checkAt !== -1 && spawnAt !== -1 && checkAt < spawnAt);
  assert.match(main, /program files changed:/);
  assert.match(main, /Program files were changed\. Reinstall SJMR Accounting\./);
  assert.match(main, /return "blocked"/);
  const ready = main.indexOf("spawned = await startServer");
  const blocked = main.indexOf('spawned === "blocked"', ready);
  const wait = main.indexOf("waitBooksPort(", ready);
  assert.ok(ready !== -1 && blocked !== -1 && wait !== -1 && blocked < wait);
  assert.match(main, /starting books service heap=4096/);
  assert.match(main, /spawn\(nodeExe, \["--max-old-space-size=4096", runJs\]/);
  assert.match(main, /server file check/);
  const packer = fs.readFileSync(path.join(root, "scripts/pack-electron.mjs"), "utf8");
  assert.ok(packer.indexOf("await beforeSeal") < packer.indexOf("await sealElectronWindow"));
  const win = fs.readFileSync(path.join(root, "scripts/pack-windows.mjs"), "utf8");
  const copyAt = win.indexOf('join(appDir, "server-manifest.json")');
  assert.ok(copyAt !== -1);
});
