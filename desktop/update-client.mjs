// Community Edition: program updates come from the project's releases page, not from an update server.
import fs from "node:fs";
import path from "node:path";

export function readBuildInfo(root) {
  for (const rel of [["static", "sjmr-desktop.json"], ["sjmr-desktop.json"]]) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(root, ...rel), "utf8"));
      return { version: String(j.version || ""), build: String(j.commit || ""), built: String(j.built || "") };
    } catch {
      /* try the next place */
    }
  }
  return { version: "", build: "", built: "" };
}

const OFF = "Automatic updates are part of the paid edition. Download new Community Edition releases from the project page.";
export function offerFrom() { return null; }
export function updateIdentity() { return null; }
export function cleanupUpdateStage() {}
export function createUpdater() {
  const state = { state: "off", available: false, popupDefault: false, error: OFF };
  return {
    status: () => ({ ...state }),
    check: async () => ({ ok: false, error: OFF }),
    download: () => ({ ok: false, error: OFF }),
    installTarget: async () => ({ ok: false, error: OFF }),
  };
}
