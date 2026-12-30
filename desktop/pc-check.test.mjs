// "Check this PC" (Owner 2026-11-03): advice only, in the setup (before anything is installed) and in About.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runPcCheck } from "./pc-check.mjs";

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");
const SCRIPT = new URL("./pc-check.ps1", import.meta.url).pathname;
const SHELL = ["pwsh", "powershell"].find((c) => spawnSync(c, ["-NoProfile", "-Command", "exit 0"]).status === 0);
const skip = SHELL ? false : "PowerShell is required";

function check(facts, role = "server") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-pcchk-"));
  try {
    const f = path.join(dir, "facts.json"); fs.writeFileSync(f, JSON.stringify(facts));
    const out = path.join(dir, "out.json"); const text = path.join(dir, "out.txt");
    const r = spawnSync(SHELL, ["-NoProfile", "-File", SCRIPT, "-FactsFile", f, "-Out", out, "-TextOut", text, "-Role", role], { encoding: "utf8", env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1" } });
    assert.equal(r.status, 0, r.stderr);
    return { json: JSON.parse(fs.readFileSync(out, "utf8")), text: fs.readFileSync(text, "utf8") };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const GOOD = { windowsBuild: 19045, is64: true, ramGb: 16, ramFreeGb: 9, logical: 8, install: { drive: "C:", freeGb: 120, type: "ssd" }, data: { drive: "C:", freeGb: 120, type: "ssd" } };

test("the script is plain ASCII and changes nothing (no admin, no writes except its own result files)", () => {
  const src = read("./pc-check.ps1");
  assert.equal([...src].some((ch) => ch.charCodeAt(0) > 127), false);
  assert.doesNotMatch(src, /Set-Item|New-Item|Remove-Item|Start-Process|Invoke-Expression|Set-Service|Stop-Service|reg add|netsh/i);
  assert.match(src, /exit 0/, "it never fails the setup");
});

test("a good PC is fine; a weak one gets plain advice and the level warn; nothing blocks", { skip }, () => {
  const good = check(GOOD);
  assert.equal(good.json.level, "ok");
  assert.match(good.json.summary, /fine for SJMR Accounting/);
  assert.equal(good.json.advice.length, 0);
  assert.match(good.text, /This PC: 16 GB memory \(9 GB free now\), 8 processor cores\. Drive C: has 120 GB free \(SSD\)\./);
  const weak = check({ ...GOOD, ramGb: 3.9, ramFreeGb: 1, logical: 2, install: { drive: "C:", freeGb: 2, type: "hdd" }, data: { drive: "C:", freeGb: 2, type: "hdd" } });
  assert.equal(weak.json.level, "warn");
  const text = weak.json.advice.map((a) => a.text).join("\n");
  assert.match(text, /3\.9 GB memory\. SJMR will probably be slow/);
  assert.match(text, /Only 1 GB memory is free now/);
  assert.match(text, /Only 2 GB is free on drive C:/);
  assert.match(text, /hard disk \(HDD\)/);
  assert.match(text, /main PC that other computers and phones connect to/);
  assert.match(weak.json.summary, /You can still continue/);
  assert.equal((text.match(/Drive|drive C:/g) || []).length, 1, "one drive line when program and books share a drive");
});

test("thresholds: 8 GB memory and 4 cores are good, 4 to 8 GB and 2 to 3 cores are a note, an old Windows is a warning; a client PC gets no main-PC advice", { skip }, () => {
  assert.equal(check({ ...GOOD, ramGb: 8 }).json.level, "ok");
  assert.equal(check({ ...GOOD, ramGb: 6 }).json.level, "note");
  assert.equal(check({ ...GOOD, logical: 3 }).json.level, "note");
  assert.equal(check({ ...GOOD, windowsBuild: 14393 }).json.level, "warn");
  assert.equal(check({ ...GOOD, is64: false }).json.level, "warn");
  const client = check({ ...GOOD, ramGb: 6 }, "client");
  assert.doesNotMatch(client.json.advice.map((a) => a.text).join(" "), /main PC that other computers/);
  const two = check({ ...GOOD, install: { drive: "C:", freeGb: 50, type: "ssd" }, data: { drive: "D:", freeGb: 1.2, type: "hdd" } });
  assert.match(two.json.advice.map((a) => a.text).join(" "), /Only 1\.2 GB is free on drive D: \(books\)/);
});

test("About: the wrapper returns the script's answer in a safe shape, and a PC that cannot be checked just says so", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-pcw-"));
  try {
    const script = path.join(dir, "pc-check.ps1"); fs.writeFileSync(script, "# x");
    const ok = await runPcCheck({ installDir: dir, dataDir: path.join(dir, "data"), platform: "win32", script, run: async (_s, args) => { fs.writeFileSync(args[args.indexOf("-Out") + 1], JSON.stringify({ ok: true, level: "note", summary: "advice", advice: [{ level: "note", text: "More memory helps." }, { level: "bogus", text: "x" }, { nope: 1 }], facts: { ramGb: 8 } })); return { ok: true }; } });
    assert.equal(ok.level, "note");
    assert.deepEqual(ok.advice.map((a) => a.level), ["note", "note"], "an unknown level becomes a note; a row without text is dropped");
    assert.equal(ok.facts.ramGb, 8);
    assert.equal((await runPcCheck({ installDir: dir, platform: "linux", script })).level, "unknown");
    assert.match((await runPcCheck({ installDir: dir, platform: "win32", script: path.join(dir, "missing.ps1") })).summary, /missing from this installation/);
    const broken = await runPcCheck({ installDir: dir, platform: "win32", script, run: async () => ({ ok: false }) });
    assert.equal(broken.level, "unknown");
    assert.match(broken.summary, /could not be checked/);
    const seen = []; await runPcCheck({ installDir: dir + path.sep, dataDir: "", role: "client", platform: "win32", script, run: async (_s, a) => { seen.push(a); return { ok: false }; } });
    assert.deepEqual(seen[0].slice(2), ["-Role", "client", "-InstallDir", dir], "a trailing slash is removed so PowerShell reads the folder right");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("progress for the setup screen: -ProgressOut writes the steps, 100 only after the result file exists, no files without the switch", { skip }, () => {
  const src = read("./pc-check.ps1");
  assert.ok(src.lastIndexOf('Step 100 "Finished"') > src.indexOf("WriteAllText($TextOut"), "100 % is written after the report file");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-pcp-"));
  try {
    const f = path.join(dir, "facts.json"); fs.writeFileSync(f, JSON.stringify(GOOD));
    const base = path.join(dir, "pc-check"); const text = path.join(dir, "pc-check.txt");
    const env = { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1" };
    const r = spawnSync(SHELL, ["-NoProfile", "-File", SCRIPT, "-FactsFile", f, "-TextOut", text, "-ProgressOut", base, "-Role", "server"], { encoding: "utf8", env });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(base + ".pct", "utf8"), "100");
    assert.equal(fs.readFileSync(base + ".step", "utf8"), "Finished");
    assert.ok(fs.existsSync(text));
    const none = path.join(dir, "other"); fs.mkdirSync(none);
    const r2 = spawnSync(SHELL, ["-NoProfile", "-File", SCRIPT, "-FactsFile", f, "-Role", "client"], { encoding: "utf8", env, cwd: none });
    assert.equal(r2.status, 0, r2.stderr);
    assert.deepEqual(fs.readdirSync(none), [], "without the switch nothing is written");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("wiring: the check is optional (a button on the database page), shows a progress screen then the result; About panel, route, files packed", () => {
  const nsi = read("./installer/sjmr-installer.nsi");
  assert.match(nsi, /Page custom DataPage DataPageLeave\nPage custom DbFoundPage DbFoundPageLeave\nPage custom EnginePage EnginePageLeave/);
  assert.doesNotMatch(nsi, /Page custom PcCheckPage|Function PcCheckPage/, "no automatic check page any more (it showed a blank screen while it ran)");
  const page = nsi.slice(nsi.indexOf("Function DbFoundPage\n"), nsi.indexOf("Function DbShow\n"));
  assert.match(page, /Call UpdatePagePre\s+\$\{If\} \$\{Silent\}\s+Abort/, "updates and silent setups skip it");
  assert.match(page, /\$\{NSD_CreateButton\}[^\n]*"Compatibility check"/);
  assert.match(page, /\$\{NSD_OnClick\} \$MainBtn DbCheckClick/);
  assert.match(page, /msctls_progress32/, "a progress bar");
  assert.doesNotMatch(page, /pc-check\.ps1|ExecToStack|nsExec/, "nothing is run until the button is pressed");
  const click = nsi.slice(nsi.indexOf("Function DbCheckClick"), nsi.indexOf("Function DbCheckTick"));
  assert.match(click, /ExecShell "open"[^\n]*pc-check\.ps1[^\n]*-ProgressOut[^\n]*SW_HIDE/, "runs hidden and does not wait");
  assert.match(click, /NSD_CreateTimer\} DbCheckTick 150/);
  assert.match(click, /Call DbLockButtons/, "Back / Next are locked while it runs");
  const tick = nsi.slice(nsi.indexOf("Function DbCheckTick"), nsi.indexOf("Function DbCheckGiveUp"));
  assert.match(tick, /pc-check\.pct/); assert.match(tick, /pc-check\.step/);
  assert.match(tick, /IntOp \$ChkShown \$ChkShown \+ 3/, "the bar moves smoothly toward the reported value");
  assert.match(nsi.slice(nsi.indexOf("Function DbCheckGiveUp"), nsi.indexOf("Function DbCheckFinish")), /The PC could not be checked\. You can continue\./);
  const result = nsi.slice(nsi.indexOf("Function DbCheckShowResult"), nsi.indexOf("Function DbCheckClose"));
  assert.match(result, /StrCpy \$0 1\s+Call DbLockButtons/, "Back / Next are free again when the result is shown");
  assert.doesNotMatch(nsi.slice(nsi.indexOf("Function DbFoundPage\n"), nsi.indexOf("Function EnginePage\n")), /MB_|Quit|SetErrorLevel/, "the page never blocks or ends the setup");
  const server = read("./books-server.mjs");
  assert.match(server, /url\.pathname === "\/__desktop\/pc-check" && method === "POST"/);
  const about = read("../src/components/app-shell.tsx");
  assert.match(about, /<UpdateCard compact \/>/);
  assert.match(about, /<PcCheckPanel compact \/>/);
  const pack = read("../scripts/pack-windows.mjs");
  assert.equal((pack.match(/"pc-check\.mjs"/g) || []).length, 4);
  assert.equal((pack.match(/"pc-check\.ps1"/g) || []).length, 3);
});
