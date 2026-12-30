import fs from "node:fs";
import path from "node:path";

const RETIRED = "Twingate remote access was removed. Use office LAN addresses.";

export function remoteStatePath(dir) {
  return path.join(dir, "remote-access.json");
}

export function retireRemoteFiles(dir) {
  if (!dir) return;
  for (const name of ["remote-access.json", "twingate.json", "twingate-token.json"]) {
    try {
      fs.unlinkSync(path.join(dir, name));
    } catch {
      /* absent */
    }
  }
}

export async function handleRemoteRequest({ stateDir }) {
  retireRemoteFiles(stateDir);
  return {
    status: 410,
    body: {
      ok: false,
      retired: true,
      enabled: false,
      state: "removed",
      error: RETIRED,
      keyRetained: false,
    },
  };
}

export async function checkTwingateAccount() {
  return { ok: false, retired: true, error: RETIRED };
}
