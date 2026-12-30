// Owner 2026-10-31: setup stops EVERY SJMR process itself (PostgreSQL, app, books server, children).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { describe, it, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const nsi = readFileSync(join(ROOT, "desktop", "installer", "sjmr-installer.nsi"), "utf8");
const ps = readFileSync(join(ROOT, "desktop", "installer", "stop-all.ps1"), "utf8");
const fn = (name) => nsi.slice(nsi.indexOf(`Function ${name}`), nsi.indexOf("FunctionEnd", nsi.indexOf(`Function ${name}`)));
const sec = nsi.slice(nsi.indexOf('Section "SJMR Accounting" SecMain'), nsi.indexOf("SectionEnd", nsi.indexOf('Section "SJMR Accounting" SecMain')));

describe("setup stops all SJMR processes", () => {
  it("runs after the app close and before any file is replaced", () => {
    const iStop = sec.indexOf("Call StopApp"), iAll = sec.indexOf("Call StopAllSjmr"), iPlan = sec.indexOf('!include "${PLAN_FILE}"');
    assert.ok(iStop > 0 && iStop < iAll && iAll < iPlan, "order: StopApp -> StopAllSjmr -> files");
    assert.doesNotMatch(nsi, /vpn|winnet|wintun/i, "Community Edition setup has no VPN parts");
    assert.ok(sec.indexOf('File "/oname=Stop-All.ps1" "stop-all.ps1"') < iAll);
  });
  it("has a time limit; silent setups never show a message; the message names the program and PID", () => {
    const f = fn("StopAllSjmr");
    assert.match(f, /nsExec::ExecToStack \/TIMEOUT=\d+[^\n]*-NonInteractive[^\n]*Stop-All\.ps1" -Action Stop/);
    assert.match(f, /\$\{If\} \$\{Silent\}[\s\S]*?SetErrorLevel 3\s+Abort/);
    assert.ok(f.indexOf("${If} ${Silent}") < f.indexOf("MessageBox"));
    for (const line of f.split("\n").filter((l) => l.includes("MessageBox"))) assert.match(line, /\/SD IDCANCEL/);
    assert.match(f, /stop-all-blocked\.txt/);
    assert.match(ps, /\(PID \{1\}\)/);
  });
  it("puts the services back after setup, also when setup fails", () => {
    // Audit BUG-05: start type restored first, then PostgreSQL checked; a failed restart can be retried.
    assert.match(sec, /services_resume_retry:\s+[^\n]*\n\s+Call RestoreSjmrServices/);
    const complete = sec.slice(sec.indexOf("services_resume_retry:"), sec.indexOf('!insertmacro Phase 960'));
    assert.match(complete, /\$\{If\} \$0 == 0[\s\S]*-EnsurePostgresRunning/);
    assert.match(complete, /IDRETRY services_resume_retry/);
    assert.doesNotMatch(fn("AbortSetup") + fn(".onInstFailed"), /-EnsurePostgresRunning/);
    assert.match(fn("RestoreSjmrServices"), /\$\{Else\}\s+StrCpy \$0 0/);
    const fin = ps.slice(ps.indexOf("} else {\n  $state = Read-State"));
    assert.ok(fin.indexOf("if (-not $ok) { exit 3 }") < fin.indexOf("$state.finished = $true"), "finished is saved only after a successful restart");
    assert.match(fn(".onInstFailed"), /Call RestoreSjmrServices/);
    assert.match(fn("RestoreSjmrServices"), /-Action Finish/);
  });
  it("stop-all.ps1: service disabled while stopping, timeout then kill; postgres via pg_ctl; Stop-Process then taskkill /F /T; lock check", () => {
    assert.match(ps, /'config', \$ServiceName, 'start=', 'disabled'/);
    assert.match(ps, /'stop', \$ServiceName/);
    assert.match(ps, /ServiceTimeoutSec[\s\S]*taskkill\.exe \/PID \$i\.ProcessId \/T \/F/);
    assert.match(ps, /pg_ctl\.exe[\s\S]*stop -m fast/);
    assert.match(ps, /-WorkingDirectory/);
    assert.match(ps, /Stop-Process -Id \$p\.ProcessId -Force[\s\S]*taskkill\.exe \/PID \$p\.ProcessId \/T \/F/);
    assert.match(ps, /\$gp\.Modules/, "processes that loaded an SJMR DLL count too");
    assert.match(ps, /\[IO\.File\]::Move\(\$file, \$tmp\)/, "rename lock check");
    assert.match(ps, /LockTimeoutSec/);
    assert.match(ps, /\$locked = @\(Locked-Files \$locked\)/, "retries only the files still locked");
    assert.doesNotMatch(ps, /Get-ChildItem[^\n]*-Recurse/);
    assert.match(nsi, /Phase 10 "Checking background services and program files"/);
    assert.match(ps, /Sc-StartType \$state\.startMode/);
    assert.match(ps, /\[int\]\$SkipProcessId = 0/);
    assert.match(ps, /if \(\$SkipProcessId -gt 4 -and \$p\.ProcessId -eq \$SkipProcessId\) \{ continue \}/, "exact setup PID, not a broad exe-name exception");
    assert.match(ps, /wasRunning[\s\S]*'start', \$ServiceName/);
    assert.doesNotMatch(ps, /books\\\\\*|Remove-Item[^\n]*books/i, "never touches books");
    assert.doesNotMatch(ps, /\| *Out-String *\| *& *cmd|cmd \/c npm/i);
    assert.equal([...ps].some((ch) => ch.charCodeAt(0) > 127), false, "ASCII (PowerShell 5.1)");
  });
});

describe("automatic update is not killed by its own close-all step (Owner 2026-11-06)", () => {
  it("passes the exact executing setup PID to every process sweep", () => {
    const f = fn("StopAllSjmr");
    assert.match(f, /GetCurrentProcessId\(\) i \.r0/);
    assert.match(f, /StrCpy \$R9 \$0/);
    assert.match(f, /-SkipProcessId \$R9 -SetupPath "\$EXEPATH" -LockList "\$PLUGINSDIR\\install-locks\.txt" \$R8/);
    assert.match(ps, /\[int\]\$SkipProcessId = 0/);
    assert.match(ps, /if \(\$SkipProcessId -gt 4 -and \$p\.ProcessId -eq \$SkipProcessId\) \{ continue \}/);
    assert.doesNotMatch(ps, /SJMR-Accounting-Setup[^\n]*(continue|exclude)/i);
  });

  it("puts the database service back on cancellation and returns a failed update result", () => {
    assert.match(nsi, /!define MUI_CUSTOMFUNCTION_ABORT AbortSetup/);
    const f = fn("AbortSetup");
    assert.match(f, /Call RestoreSjmrServices\s+StrCpy \$R1 \$0/);
    assert.match(f, /Setup cancelled/);
    assert.match(f, /Call WriteUpdateResult/);
    assert.match(f, /StrCpy \$UpdateCode "2"/);
    assert.match(f, /\$\{If\} \$R1 != 0[\s\S]*service could not be restored/);
    assert.match(fn(".onInstFailed"), /Call RestoreSjmrServices\s+!insertmacro SetupLog "Setup failed/);
  });

  it("keeps a running database unfinished on a restore failure and reports it", () => {
    const finish = ps.slice(ps.indexOf("} else {\n  $state = Read-State"));
    assert.match(finish, /Run-Sc @\('qc', 'SJMR-PostgreSQL'\)/);
    assert.match(finish, /if \(-not \$pg\) \{[^\n]*exit 6/);
    assert.ok(finish.indexOf("if ($pg.Status -ne 'Running')") < finish.indexOf("Add-Member -NotePropertyName pgFinished"), "only a verified Running database is marked finished");
    assert.match(finish, /did not enter Running/);
    const state = finish.slice(0, finish.indexOf("Add-Member -NotePropertyName pgFinished"));
    assert.match(state, /could not be started/);
  });

  it("cleans the isolated setup directory after the executable is copied", () => {
    assert.match(nsi, /Var SetupTempDir/);
    assert.match(nsi, /GetOptions\} \$R0 "\/SETUPTEMP=" \$R1/);
    assert.match(nsi, /GetFileName\} "\$EXEDIR" \$R2/);
    assert.match(nsi, /StrCpy \$R4 \$R2 13/);
    assert.match(nsi, /update-client\.mjs" --cleanup-stage "\$SetupTempDir" --install-dir "\$INSTDIR"/);
    assert.doesNotMatch(nsi.slice(nsi.indexOf("Function .onGUIEnd"), nsi.indexOf("Function InstShow")), /Delete "\$SetupTempDir/);
  });
});

test("PowerShell setup filtering and DB restore keep the updater alive and failed restores retryable", { skip: (() => {
  const r = spawnSync(process.platform === "win32" ? "powershell.exe" : "pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion"]);
  return r.status !== 0 && "PowerShell is not installed";
})() }, () => {
  const shell = process.env.SJMR_TEST_POWERSHELL || (process.platform === "win32" ? "powershell.exe" : "pwsh");
  const result = spawnSync(shell, ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "desktop", "installer", "stop-all.test.ps1")], { encoding: "utf8", timeout: 45000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /PASS: exact setup PID/);
  assert.match(result.stdout, /PASS: database restore failure is nonzero/);
  assert.match(result.stdout, /PASS: database success is marked only after Running/);
  assert.match(result.stdout, /PASS: manual setup repairs stopped owned service/);
  assert.match(result.stdout, /PASS: only planned files are probed/);
});

test("the real NSIS register handoff sends a positive setup PID to PowerShell", () => {
  const source = fn("StopAllSjmr");
  // System r0..r9 are NSIS $0..$9; R0..R9 are separate registers.
  const registers = new Map();
  const output = source.match(/GetCurrentProcessId\(\) i \.r(\d+)/);
  assert.ok(output);
  const index = Number(output[1]);
  registers.set(index < 10 ? `$${index}` : `$R${index - 10}`, "4321");
  for (const copy of source.matchAll(/StrCpy (\$(?:R)?\d) (\$(?:R)?\d)/g)) registers.set(copy[1], registers.get(copy[2]) || "");
  const argument = source.match(/-SkipProcessId (\$(?:R)?\d)/);
  assert.ok(argument);
  assert.equal(registers.get(argument[1]), "4321", "the command must use the register actually populated by System::Call");
});
