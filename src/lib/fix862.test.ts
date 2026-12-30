// Fix 862: the company switch "Enable Job Work" decides on every screen, not only the licence.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { jobWorkOn, setLicensedModules } from "@/lib/module-flags";

const src = (p: string) => readFileSync(p, "utf8");

test("job work needs the licence and the company switch; unknown settings = hidden", () => {
  setLicensedModules(null);
  assert.equal(jobWorkOn({ job_work_enabled: true }), true);
  for (const s of [null, undefined, {}, { job_work_enabled: false }, { job_work_enabled: null }]) assert.equal(jobWorkOn(s), false);
  setLicensedModules(["invoices", "licenceV9"]); assert.equal(jobWorkOn({ job_work_enabled: true }), false);
  setLicensedModules(null);
});

test("no screen decides by the licence alone (only Settings, which has to show the switch)", () => {
  const files = ["src/components", "src/routes/_authed"].flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx")).map((f) => `${dir}/${f}`));
  assert.ok(files.length > 100);
  assert.deepEqual(files.filter((f) => /isModuleEnabled\([^)]*"jobs"\)/.test(src(f))), ["src/routes/_authed/settings.tsx"]);
  assert.match(src("src/components/job-picker.tsx"), /const enabled = jobWorkOn\(settings\)/);
  const shell = src("src/components/app-shell.tsx");
  assert.match(shell, /if \(item\.module === "jobs" && settings && !jobWorkOn\(settings\)\) return false;/);
  assert.match(shell, /pathModule === "jobs" && !jobWorkOn\(settings\)/, "a saved link to the Jobs screen says it is switched off");
});
