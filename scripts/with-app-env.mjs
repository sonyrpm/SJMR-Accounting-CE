#!/usr/bin/env node
/**
 * Starts a tool of this project (Vite, for `npm run dev` and `npm run build`) and passes on its answer.
 *
 *   node scripts/with-app-env.mjs <command> [args…]
 */
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { constants as osConstants } from "node:os";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** The exit code of a finished tool. A tool stopped by a signal answers 128 + the signal number, as a shell does. */
export function exitStatusFromChild(code, signal) {
  if (signal) return 128 + (osConstants.signals[signal] ?? 1);
  return code ?? 1;
}

/** The project folder (this file is in `<project>/scripts/`). */
export function projectRoot() {
  return dirname(dirname(fileURLToPath(import.meta.url)));
}

/** Is this module the script that Node was asked to run? Links in the path are followed on both sides. */
export function isMainModule(moduleUrl) {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === fileURLToPath(moduleUrl);
  } catch {
    return false;
  }
}

function main([command, ...args]) {
  if (!command) {
    console.error("usage: node scripts/with-app-env.mjs <command> [args…]");
    process.exit(2);
  }
  const child = spawn(command, args, { stdio: "inherit" });
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  child.on("error", (err) => {
    console.error(`Could not start ${command}:`, err?.message || err);
    process.exit(127);
  });
  child.on("exit", (code, signal) => process.exit(exitStatusFromChild(code, signal)));
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2));
