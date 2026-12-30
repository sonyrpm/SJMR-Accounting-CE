// Pre-merge review finding 6 (2026-11-04): the uninstaller must stop and delete the fixed service name SJMR-PostgreSQL only when the service runs
// from THIS install folder. The real PowerShell text of the uninstaller is run here with the Windows cmdlets replaced by recording stand-ins.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import test from "node:test";

const nsi = fs.readFileSync(new URL("./installer/sjmr-installer.nsi", import.meta.url), "utf8");
const SHELL = ["pwsh", "powershell"].find((c) => spawnSync(c, ["-NoProfile", "-Command", "exit 0"]).status === 0);
const skip = SHELL ? false : "PowerShell is required";

/** The uninstaller's service step as plain PowerShell for `instdir` (NSIS escapes undone). */
function serviceStep(instdir) {
  const at = nsi.indexOf("Get-CimInstance Win32_Service");
  const start = nsi.lastIndexOf('-Command "', at) + '-Command "'.length;
  const end = nsi.indexOf('"`', start);
  return nsi.slice(start, end).replace(/\$\$/g, "$").replace(/\\"/g, '"').replace(/\$INSTDIR/g, instdir);
}

function run(pathName, instdir = "C:\\SJMRSmoke\\postgresql") {
  const mock = `
$global:calls = New-Object System.Collections.ArrayList
function Get-CimInstance { param($ClassName, $Filter, $ErrorAction)
  if ($ClassName -eq 'Win32_Service') { if ('${pathName}' -eq '') { return $null }; return [pscustomobject]@{ Name = 'SJMR-PostgreSQL'; PathName = '${pathName}' } }
  return @() }
function Get-Service { param($Name, $ErrorAction) $o = [pscustomobject]@{ Name = $Name }; $o | Add-Member -MemberType ScriptMethod -Name WaitForStatus -Value { param($s, $t) } ; return $o }
function Stop-Service { param($Name, [switch]$Force, $ErrorAction) [void]$global:calls.Add('stop ' + $Name) }
function sc.exe { [void]$global:calls.Add('sc ' + ($args -join ' ')) }
function taskkill.exe { [void]$global:calls.Add('taskkill ' + ($args -join ' ')) }
`;
  const out = spawnSync(SHELL, ["-NoProfile", "-Command", `${mock}\n${serviceStep(instdir)}\n$global:calls -join ';'`], { encoding: "utf8", env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1" } });
  assert.equal(out.status, 0, out.stderr);
  return out.stdout.trim();
}

test("a service that runs from this install folder is stopped and deleted", { skip }, () => {
  const out = run('"C:\\SJMRSmoke\\postgresql\\pgsql\\bin\\pg_ctl.exe" runservice -N "SJMR-PostgreSQL" -D "C:\\SJMRSmoke\\postgresql\\books\\native\\pg18"');
  assert.match(out, /stop SJMR-PostgreSQL;sc delete SJMR-PostgreSQL/);
  assert.doesNotMatch(out, /another SJMR copy/);
});

test("a service of ANOTHER SJMR copy is left alone and the log says so (a test PC had one under C:\\Users\\user)", { skip }, () => {
  const out = run('"C:\\Users\\user\\AppData\\Local\\SJMRAccounting\\pgsql\\bin\\pg_ctl.exe" runservice -N "SJMR-PostgreSQL" -D "C:\\Users\\user\\AppData\\Local\\SJMRAccounting\\books\\native\\pg18"');
  assert.doesNotMatch(out, /stop |sc delete/, "no stop, no delete");
  assert.match(out, /belongs to another SJMR copy and was left alone/);
});

test("the folder name is compared with the whole path: a longer sibling folder is not this install", { skip }, () => {
  const out = run('"C:\\SJMRSmoke\\postgresql-old\\pgsql\\bin\\pg_ctl.exe" runservice -N "SJMR-PostgreSQL"');
  assert.match(out, /another SJMR copy/); assert.doesNotMatch(out, /sc delete/);
});

test("no service at all: nothing is touched and nothing is said", { skip }, () => {
  assert.equal(run(""), "");
});

test("wiring: the process clean-up stays limited to this install folder and the step sits before the books are unlocked", () => {
  const un = nsi.slice(nsi.indexOf('Section "Uninstall"'));
  assert.match(un, /Name='postgres\.exe' OR Name='pg_ctl\.exe'[\s\S]{0,260}StartsWith\('\$INSTDIR\\pgsql\\'/);
  assert.ok(un.indexOf("Win32_Service") > 0 && un.indexOf("Win32_Service") < un.indexOf("Call un.UnlockDir"));
});
