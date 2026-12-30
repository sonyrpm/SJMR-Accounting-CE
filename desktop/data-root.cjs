"use strict";

const fs = require("fs");
const path = require("path");

/**
 * Data folder for books, backups, PDFs, security and logs.
 * Setup writes <installDir>/data-location.json { "dataDir": "<absolute path>" } only when the
 * user chose a folder other than the program folder. A missing file keeps the program folder.
 * A bad, relative, network, missing or unwritable folder is refused. Setup creates the folder.
 */
function dataFolderError(dataDir) {
  const err = new Error("Your data folder is not available:\n" + String(dataDir || "") + "\n\nConnect that drive or restore the folder, then open SJMR Accounting again. Books were not opened.");
  err.code = "SJMR_DATA_FOLDER";
  err.dataDir = String(dataDir || "");
  return err;
}

function readLocationText(file) {
  const buf = fs.readFileSync(file);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString("utf16le");
  return buf.toString("utf8").replace(/^\uFEFF/, "");
}

function resolveDataRoot(installDir) {
  const base = path.resolve(String(installDir || "."));
  const file = path.join(base, "data-location.json");
  if (!fs.existsSync(file)) return base;
  let raw;
  try {
    raw = readLocationText(file);
  } catch {
    throw dataFolderError("");
  }
  let wanted;
  try {
    const parsed = JSON.parse(raw);
    wanted = parsed && typeof parsed.dataDir === "string" ? parsed.dataDir.trim() : "";
  } catch {
    throw dataFolderError("");
  }
  if (!wanted || !path.isAbsolute(wanted) || wanted.startsWith("\\\\")) throw dataFolderError(wanted);
  const dir = path.resolve(wanted);
  let info;
  try {
    info = fs.statSync(dir);
  } catch {
    throw dataFolderError(dir);
  }
  if (!info.isDirectory()) throw dataFolderError(dir);
  try {
    fs.accessSync(dir, fs.constants.W_OK);
  } catch {
    throw dataFolderError(dir);
  }
  return dir;
}

module.exports = { resolveDataRoot };
