import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { resolveDataRoot } = require("./data-root.cjs");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-data-root-"));
}

test("no data-location.json keeps the program folder", () => {
  const install = tempDir();
  try {
    assert.equal(resolveDataRoot(install), path.resolve(install));
  } finally {
    fs.rmSync(install, { recursive: true, force: true });
  }
});

test("a valid data-location.json points at an existing folder and does not create one", () => {
  const install = tempDir();
  const outside = tempDir();
  const missing = path.join(outside, "SJMR-Data");
  try {
    fs.writeFileSync(path.join(install, "data-location.json"), JSON.stringify({ dataDir: outside }));
    assert.equal(resolveDataRoot(install), path.resolve(outside));
    fs.writeFileSync(path.join(install, "data-location.json"), JSON.stringify({ dataDir: missing }));
    assert.throws(() => resolveDataRoot(install), (err) => err && err.code === "SJMR_DATA_FOLDER" && err.dataDir === path.resolve(missing));
    assert.equal(fs.existsSync(missing), false);
  } finally {
    fs.rmSync(install, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("a UTF-16 data-location.json is accepted", () => {
  const install = tempDir();
  const outside = tempDir();
  try {
    const json = JSON.stringify({ dataDir: outside });
    const body = Buffer.from(json, "utf16le");
    fs.writeFileSync(path.join(install, "data-location.json"), Buffer.concat([Buffer.from([0xff, 0xfe]), body]));
    assert.equal(resolveDataRoot(install), path.resolve(outside));
  } finally {
    fs.rmSync(install, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("relative path, network path, bad JSON or a file in the way are refused", () => {
  const install = tempDir();
  const file = path.join(install, "data-location.json");
  const expectCode = (dataDir) => {
    assert.throws(() => resolveDataRoot(install), (err) => err && err.code === "SJMR_DATA_FOLDER" && err.dataDir === dataDir);
  };
  try {
    fs.writeFileSync(file, JSON.stringify({ dataDir: "SJMR-Data" }));
    expectCode("SJMR-Data");
    fs.writeFileSync(file, JSON.stringify({ dataDir: "\\\\server\\share\\SJMR" }));
    expectCode("\\\\server\\share\\SJMR");
    fs.writeFileSync(file, "{ not json");
    expectCode("");
    fs.writeFileSync(file, JSON.stringify({ dataDir: "" }));
    expectCode("");
    const blocker = path.join(install, "blocker.txt");
    fs.writeFileSync(blocker, "x");
    fs.writeFileSync(file, JSON.stringify({ dataDir: blocker }));
    expectCode(path.resolve(blocker));
  } finally {
    fs.rmSync(install, { recursive: true, force: true });
  }
});
