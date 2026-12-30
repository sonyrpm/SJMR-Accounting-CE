// Review M1: a folder name with ' (D'Souza, O'Brien) must not break or change the elevated PowerShell command.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { elevatedNodeCommand, psq, winArg } from "./elevate.mjs";
import { elevatedCreateDbCommand } from "./native-company-db.mjs";
import { elevatedMaintenanceCommand } from "./native-maintenance.mjs";
import { elevatedCommand } from "./native-add.mjs";

// Read the two single-quoted literals back the way PowerShell does ('' -> ').
const literals = (cmd) => [...cmd.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'"));

test("quote helpers", () => {
  assert.equal(psq("O'Brien"), "'O''Brien'");
  assert.equal(winArg("C:\\a b\\"), '"C:\\a b\\\\"', "trailing backslash is doubled so it cannot swallow the closing quote");
  assert.throws(() => winArg('C:\\x" -Verb'), /cannot be used/);
  assert.throws(() => winArg("a\nb"), /cannot be used/);
});

test("a path with an apostrophe stays inside one argument", () => {
  const root = "C:\\Users\\D'Souza\\SJMR Data";
  const cmd = elevatedCreateDbCommand("C:\\SJMR Accounting", root, `${root}\\books\\c'1`, "c1");
  const [node, args] = literals(cmd);
  assert.equal(node, path.join("C:\\SJMR Accounting", "node.exe"));
  assert.ok(args.includes(`--root "${root}"`) && args.includes(`--company-dir "${root}\\books\\c'1"`));
  // the text outside the two literals is fixed and holds nothing of the path
  const outside = cmd.replace(/'(?:[^']|'')*'/g, "''");
  assert.equal(outside, "$p = Start-Process -FilePath '' -ArgumentList ('') -Verb RunAs -Wait -PassThru -WindowStyle Hidden; exit $p.ExitCode");
});

test("a crafted folder name cannot add arguments or commands", () => {
  const evil = "C:\\x'); Remove-Item C:\\ -Recurse; ('";
  const cmd = elevatedCreateDbCommand("C:\\SJMR", evil, evil, "id1");
  const outside = cmd.replace(/'(?:[^']|'')*'/g, "''");
  assert.ok(!/Remove-Item/.test(outside));
  assert.throws(() => elevatedCreateDbCommand("C:\\SJMR", 'C:\\x" --evil "', "C:\\d", "id1"));
});

test("the remaining commands use it; setup keeps the Windows user from PowerShell", () => {
  assert.match(elevatedMaintenanceCommand("C:\\S", "D:\\D", "D:\\D\\b", "main", "n", "C:\\r\\x.json", "test-copy"), /--result "C:\\r\\x\.json"/);
  const setup = elevatedCommand("C:\\SJMR", "D:\\Data");
  assert.match(setup, /\$env:USERDOMAIN \+ '\\' \+ \$env:USERNAME/);
  assert.match(setup, /--user "'/);
  assert.equal(elevatedNodeCommand("C:\\S", "x", {}).includes("USERDOMAIN"), false);
  assert.throws(() => elevatedNodeCommand("C:\\S", "x; y", {}));
  assert.throws(() => elevatedNodeCommand("C:\\S", "x", { "a b": "1" }));
});
