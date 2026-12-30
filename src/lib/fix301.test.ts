// Fix 301: saving a backup no longer reads every saved backup to prune the list.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { vaultIdsAfterAdd } from "./db-manage.ts";

test("vaultIdsAfterAdd keeps the newest and names the surplus", () => {
  const r = vaultIdsAfterAdd(["1", "2", "3"], "4", 3);
  assert.deepEqual(r.ids, ["2", "3", "4"]);
  assert.deepEqual(r.drop, ["1"]);
  assert.deepEqual(vaultIdsAfterAdd(["1"], "1", 3), { ids: ["1"], drop: [] });
});

test("putVault does not call listVaultBackups on the normal path", () => {
  const lib = fs.readFileSync(new URL("../../src/lib/db-manage.ts", import.meta.url), "utf8");
  const fn = lib.slice(lib.indexOf("async function putVault"), lib.indexOf("export async function listVaultBackups"));
  assert.match(fn, /if \(!known\)/);
  assert.equal(fn.split("listVaultBackups()").length - 1, 1);
});
