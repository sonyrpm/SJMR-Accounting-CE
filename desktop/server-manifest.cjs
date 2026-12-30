"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function hashFileSync(file) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let read = 0;
    while ((read = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, read));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

const TOP_LEVEL = /^(node\.exe|run\.mjs|license-public-keys\.json|.*\.(?:mjs|cjs|ps1))$/;
const SKIP_DIRS = new Set(["books", "Backups", "PDF_SJMR", "app-window", "node_modules"]);

function collectServerManifest(outDir) {
  const files = {};
  for (const name of fs.readdirSync(outDir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = path.join(outDir, name);
    let st;
    try {
      st = fs.statSync(full);
    } catch {
      continue;
    }
    if (!st.isFile() || !TOP_LEVEL.test(name)) continue;
    files[name] = hashFileSync(full);
  }
  const walk = (dir, rel) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const child = `${rel}/${name}`;
      const st = fs.statSync(full);
      if (st.isDirectory()) walk(full, child);
      else if (st.isFile()) files[child] = hashFileSync(full);
    }
  };
  for (const dirName of ["functions", "static", "cheque-engine"]) {
    const dir = path.join(outDir, dirName);
    if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) walk(dir, dirName);
  }
  return { files };
}

async function verifyServerFiles({ appRoot, manifestPath, isPackaged }) {
  let text;
  try {
    text = fs.readFileSync(manifestPath, "utf8");
  } catch {
    if (isPackaged) return { ok: false, path: "server-manifest.json" };
    return { ok: true };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, path: "server-manifest.json" };
  }
  const listed = parsed && parsed.files;
  if (!listed || typeof listed !== "object" || Array.isArray(listed)) {
    return { ok: false, path: "server-manifest.json" };
  }
  const rows = await Promise.all(Object.entries(listed).map(async ([rel, expected]) => {
    const safe = String(rel || "").replaceAll("\\", "/");
    if (!safe || safe.startsWith("/") || safe.split("/").includes("..")) return { ok: false, path: safe || "server-manifest.json" };
    const full = path.join(appRoot, ...safe.split("/"));
    try {
      const actual = await hashFile(full);
      if (actual !== String(expected || "").toLowerCase()) return { ok: false, path: safe };
      return { ok: true, path: safe };
    } catch {
      return { ok: false, path: safe };
    }
  }));
  const bad = rows.find((row) => !row.ok);
  if (bad) return { ok: false, path: bad.path };
  return { ok: true };
}

module.exports = { collectServerManifest, verifyServerFiles };
