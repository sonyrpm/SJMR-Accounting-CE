// PSQL Phase 6 slice 3: "Add PostgreSQL" from inside the app (Owner decision 30.2). Administrator only, main PC only.
// Windows asks for elevation (UAC); the elevated step is the same native-cluster-cli.mjs the installer runs.
// Needs the PostgreSQL program files (<install>\pgsql): a Standard install without them is told to run setup and choose
// PostgreSQL. On success database-engine.json says "native" (new companies still stay Standard while the native flag is OFF).
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { ENGINE_FILE } from "./install-engine.mjs";
import { elevatedNodeCommand } from "./elevate.mjs";

export const NATIVE_ENGINE_JSON = '{"schema":1,"defaultEngine":"native","preview":true}';

export function elevatedCommand(installDir, root) {
  return elevatedNodeCommand(installDir, "setup", { root, install: installDir }, { userArg: true });
}

function runPs(command) {
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], { windowsHide: true, timeout: 900000 },
      (err) => resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0 }));
  });
}

export async function addPostgresql({ installDir, root, platform = process.platform, run = runPs } = {}) {
  if (platform !== "win32") return { ok: false, code: "NOT_WINDOWS", error: "PostgreSQL can be added on the Windows main PC only." };
  if (!fs.existsSync(path.join(installDir, "pgsql", "bin", "initdb.exe")))
    return { ok: false, code: "NO_FILES", error: "PostgreSQL is not installed on this PC. Run SJMR setup again and choose PostgreSQL." };
  const r = await run(elevatedCommand(installDir, root));
  if (r.code !== 0) {
    const why = r.code === 1223 ? "Windows permission was not given." : `The PostgreSQL setup stopped (code ${r.code}).`;
    return { ok: false, code: "SETUP_FAILED", exitCode: r.code, error: `${why} Your books are not affected.` };
  }
  fs.writeFileSync(path.join(installDir, ENGINE_FILE), NATIVE_ENGINE_JSON);
  return { ok: true };
}
