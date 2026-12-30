// Fix 294: after the Android Exit button the app must show the sign-in page, not a dashboard full of "Sign in to this company first".
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("a client window that has a user but no session ends its local sign-in (checked twice, 3 s apart)", () => {
  const shell = read("src/components/app-shell.tsx");
  assert.match(shell, /if \(netSessionId\(\) \|\| !peekLocalUser\(\)\) return;/);
  assert.match(shell, /isClientOfMainPc/);
  assert.match(shell, /window\.setTimeout\(resolve, 3000\)/);
  assert.doesNotMatch(shell, /__sjmrExitSignOut/, "Exit does not sign out any more");
});

