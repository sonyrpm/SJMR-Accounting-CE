/**
 * Entry of the main PC's copy of the books actions (Fix 117). `scripts/build-server-fns.mjs` bundles this file into
 * `server-fns/server-fns.mjs`; the books server loads that file once and runs actions next to the database.
 * Every module in `src/lib/server/` registers its functions by name when it is loaded (the build script imports them all).
 */
import { runRegisteredFn, serverFnRegistry } from "@/lib/server-fn-core";

export { runRegisteredFn };
/** The modules the licence allows (the main PC sets this before each action, as the window does). */
export { setLicensedModules, setLicenceModuleOff, setLicenceModuleOn } from "@/lib/module-flags";

/** Name and method of every function this build can run. */
export function listServerFns(): { name: string; method: string }[] {
  return [...serverFnRegistry.values()].map((f) => ({ name: f.name, method: f.method })).sort((a, b) => a.name.localeCompare(b.name));
}
