"use strict";

const fs = require("fs");
const path = require("path");

const ROLE_FILE = "installation-role.json";
// Fix 307: a Server installation that was switched to client mode keeps this file in its own program-data folder.
// It never changes installation-role.json (the installed role); delete the file and the PC is the main PC again.
const MODE_FILE = "client-mode.json";

function parseModeOverride(text) {
  if (text == null || !String(text).trim()) return { client: false };
  try {
    const parsed = JSON.parse(String(text));
    return { client: Boolean(parsed && parsed.mode === "client") };
  } catch {
    return { client: false };
  }
}

function parseRoleManifest(text) {
  if (text == null || !String(text).trim()) return { ok: false, missing: true, role: "", error: "" };
  let parsed;
  try {
    parsed = JSON.parse(String(text));
  } catch {
    return { ok: false, missing: false, role: "", error: "The installation role file is damaged. Repair this installation. Books were not started." };
  }
  const role = parsed && parsed.role === "client" ? "client" : parsed && parsed.role === "server" ? "server" : "";
  if (!role) {
    return { ok: false, missing: false, role: "", error: "The installation role file is damaged. Repair this installation. Books were not started." };
  }
  return { ok: true, missing: false, role, error: "" };
}

function resolveInstallRole({ manifestText, argv, modeOverrideText }) {
  const args = Array.isArray(argv) ? argv : [];
  const override = parseModeOverride(modeOverrideText);
  const wantsClient = args.includes("--client");
  const manifest = parseRoleManifest(manifestText);
  if (!manifest.missing && !manifest.ok) return { role: null, error: manifest.error, source: "manifest" };
  if (manifest.ok) {
    if (override.client && manifest.role === "server") return { role: "client", error: "", source: "switch" };
    if (wantsClient && manifest.role === "server") {
      return {
        role: null,
        error: "This folder is the Server installation. Open SJMR Accounting. Books were not started.",
        source: "manifest",
      };
    }
    if (!wantsClient && manifest.role === "client" && args.includes("--server")) {
      return {
        role: null,
        error: "This folder is the Client installation. It does not keep books on this PC.",
        source: "manifest",
      };
    }
    return { role: manifest.role, error: "", source: "manifest" };
  }
  if (wantsClient || override.client) return { role: "client", error: "", source: wantsClient ? "argument" : "switch" };
  return { role: "server", error: "", source: "legacy" };
}

function readRoleFile(root) {
  try {
    return fs.readFileSync(path.join(root, ROLE_FILE), "utf8");
  } catch {
    return "";
  }
}

function readModeOverride(dir) {
  try {
    return fs.readFileSync(path.join(dir, MODE_FILE), "utf8");
  } catch {
    return "";
  }
}

function pathIsInside(candidate, root) {
  const child = path.resolve(String(candidate || ""));
  const base = path.resolve(String(root || ""));
  if (!base) return false;
  const rel = path.relative(base, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

module.exports = {
  ROLE_FILE,
  MODE_FILE,
  parseModeOverride,
  readModeOverride,
  parseRoleManifest,
  resolveInstallRole,
  readRoleFile,
  pathIsInside,
};
