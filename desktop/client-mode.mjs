// Fix 307: run a Server installation as a client PC (and back), without touching the books.
//
// The books folder stays where it is. Switching to client mode only writes `client-mode.json` into the program-data
// folder of the Server installation; the next start then runs as a client (no books server, no VPN host).
// Switching back deletes that file. A client-only installation has no such file and no server files, so it can never
// switch to the main PC.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const MODE_FILE = "client-mode.json";

/** Per-PC switch file. Community edition: client mode is always offered to an administrator, so the switch reads On.
 *  The file stays for the paid-edition helpers that write it; its contents are not needed here. */
export function clientModeSwitchPath(root) {
  return path.join(root, "books", "client-mode-switch.json");
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- same signature as the paid edition
export function readClientModeSwitchOn(root) {
  return true;
}

export function writeClientModeSwitch(root, on, by = "") {
  const file = clientModeSwitchPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ on: on === true, by: String(by || ""), at: new Date().toISOString() }) + "\n", { mode: 0o600 });
}

export function modeFilePath(userDataDir) {
  return path.join(userDataDir, MODE_FILE);
}

export function readModeFile(userDataDir) {
  try {
    const raw = JSON.parse(fs.readFileSync(modeFilePath(userDataDir), "utf8"));
    return raw && raw.mode === "client" ? raw : null;
  } catch {
    return null;
  }
}

export function writeModeFile(userDataDir, info) {
  const file = modeFilePath(userDataDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ mode: "client", at: new Date().toISOString(), ...info }, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

export function removeModeFile(userDataDir) {
  try {
    fs.unlinkSync(modeFilePath(userDataDir));
    return true;
  } catch (err) {
    return Boolean(err && err.code === "ENOENT");
  }
}

/** Addresses of this PC (loopback and every network card). A client must never point to its own books. */
export function ownHostNames(interfaces = os.networkInterfaces(), hostname = os.hostname()) {
  const names = new Set(["localhost", "127.0.0.1", "::1", "[::1]", String(hostname || "").toLowerCase()]);
  for (const list of Object.values(interfaces || {})) {
    for (const item of list || []) if (item && item.address) names.add(String(item.address).toLowerCase());
  }
  names.delete("");
  return names;
}

export function pointsToThisPc(url, names = ownHostNames()) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
    return names.has(host) || names.has(`[${host}]`);
  } catch {
    return false;
  }
}

/**
 * What the screen may offer. Pure, so the same rule runs in the program and in the tests.
 * - direction "client": needs the Server installation with its server files, the switch ON, and a main PC address
 * - direction "server": needs a PC that was switched from a Server installation (mode file) and the server files
 */
export function modeStatus({ isClient, role, switchOn, serverFiles, modeFile }) {
  const switched = Boolean(modeFile);
  if (isClient) {
    const canReturn = switched && serverFiles === true;
    return {
      mode: "client",
      switched,
      canSwitchToClient: false,
      canSwitchToServer: canReturn,
      reason: canReturn
        ? ""
        : "This PC is a client-only installation. It has no books of its own, so it cannot become the main PC.",
    };
  }
  if (role !== "server" || serverFiles !== true) {
    return { mode: "server", switched: false, canSwitchToClient: false, canSwitchToServer: false, reason: "This installation has no server files." };
  }
  if (switchOn !== true) {
    return {
      mode: "server",
      switched: false,
      canSwitchToClient: false,
      canSwitchToServer: false,
      reason: "Client mode is switched off for this PC. The developer or the licence administrator can switch it on.",
    };
  }
  return { mode: "server", switched: false, canSwitchToClient: true, canSwitchToServer: false, reason: "" };
}

/** Answer of the safety checks before the switch. `copy` = result of the safety copy, `address` = probe of the main PC. */
export function switchRefusal({ status, address, probe, ownNames }) {
  if (!status || status.canSwitchToClient !== true) return (status && status.reason) || "Client mode is not available on this PC.";
  if (!address) return "Enter the address of the main PC first.";
  if (pointsToThisPc(address, ownNames)) {
    return "That address is this PC. A client must connect to a different PC that runs the books.";
  }
  if (!probe || probe.ok !== true) return (probe && probe.error) || "The main PC did not answer. Nothing was changed.";
  return "";
}
