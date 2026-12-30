import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const PACKAGE_RE = /^(SJMR-PostgreSQL-Package-.*\.zip|SJMR-Accounting-Setup\.exe|SJMR-Accounting-Setup-.*\.exe|SJMR-Accounting-Build-.*\.txt|SJMR-Accounting-source\.zip|SJMR-Accounting-Windows\.zip|.*\.(?:partial|download))$/i;

/**
 * After a verified installer exists, drop older generated packages in the
 * download folders. Runtime assets and unknown files stay.
 * A missing verified installer deletes nothing.
 */
export function retainGeneratedPackages(roots, keepNames, { verified = true } = {}) {
  if (!verified) return [];
  const removed = [];
  for (const root of roots) {
    if (!root || !existsSync(root)) continue;
    let names;
    try {
      names = readdirSync(root);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!PACKAGE_RE.test(name) || keepNames.has(name)) continue;
      const full = join(root, name);
      let size;
      try {
        const st = statSync(full);
        if (!st.isFile()) continue;
        size = st.size;
        rmSync(full, { force: true });
      } catch {
        continue;
      }
      removed.push({ path: full, size });
    }
  }
  return removed;
}
