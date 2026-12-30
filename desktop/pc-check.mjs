// "Check this PC" (About button). Runs the fixed script desktop/pc-check.ps1 (the same one the setup page uses) and returns its answer.
// Advice only: it reads memory, processor, disk and the Windows version, changes nothing and never blocks anything.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const UNKNOWN = (summary) => ({ ok: false, level: "unknown", summary, advice: [], facts: {} });

function defaultRun(script, args) {
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args], { windowsHide: true, timeout: 60000 }, (err) => resolve({ ok: !err }));
  });
}

/** Never throws. { ok, level: ok | note | warn | unknown, summary, advice: [{ level, text }], facts } */
export async function runPcCheck({ installDir, dataDir = "", role = "server", platform = process.platform, run = defaultRun, script = path.join(installDir || "", "pc-check.ps1") } = {}) {
  if (platform !== "win32") return UNKNOWN("The PC check is for Windows PCs.");
  if (!fs.existsSync(script)) return UNKNOWN("The PC check file is missing from this installation.");
  const tmp = path.join(os.tmpdir(), `sjmr-pc-check-${process.pid}-${Date.now()}.json`);
  try {
    const args = ["-Out", tmp, "-Role", role === "client" ? "client" : "server"];
    if (installDir) args.push("-InstallDir", String(installDir).replace(/[\\/]+$/, ""));
    if (dataDir) args.push("-DataDir", String(dataDir).replace(/[\\/]+$/, ""));
    await run(script, args);
    const raw = JSON.parse(fs.readFileSync(tmp, "utf8").replace(/^\uFEFF/, ""));
    const advice = Array.isArray(raw.advice) ? raw.advice.filter((x) => x && typeof x.text === "string").map((x) => ({ level: ["warn", "note", "ok"].includes(x.level) ? x.level : "note", text: String(x.text).slice(0, 300) })) : [];
    const level = ["ok", "note", "warn"].includes(raw.level) ? raw.level : "unknown";
    return { ok: raw.ok === true, level, summary: String(raw.summary || "").slice(0, 300), advice, facts: raw.facts && typeof raw.facts === "object" ? raw.facts : {} };
  } catch {
    return UNKNOWN("The PC could not be checked. You can carry on using SJMR.");
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch { /* nothing to remove */ }
  }
}
