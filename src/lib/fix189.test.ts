import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const shell = readFileSync(new URL("../components/app-shell.tsx", import.meta.url), "utf8");

test("Fix 189: every silent security sign-out leaves a reason for the sign-in page", () => {
  assert.match(shell, /const signOutNow = \(why: string\)/);
  assert.match(shell, /sessionStorage\.setItem\("sjmr\.forced-signout-why", why\)/);
  assert.equal((shell.match(/signOutNow\(/g) || []).length, 3); // three callers, all with a reason
  assert.doesNotMatch(shell, /signOutNow\(\)/);
});

test("Fix 189: a company-change sign-out does not sign out the other windows, and a sibling sign-out says why", () => {
  const local = readFileSync(new URL("./local-session.ts", import.meta.url), "utf8");
  const child = readFileSync(new URL("./child-session.ts", import.meta.url), "utf8");
  const login = readFileSync(new URL("../routes/login.tsx", import.meta.url), "utf8");
  assert.match(local, /export function clearLocalUser\(opts\?: \{ quiet\?: boolean \}\)/);
  assert.match(child, /if \(isQuietSignOut\(\)\) return;\s*\n\s*ch\.postMessage\(\{ v: 1, type: "bye" \}\)/);
  assert.equal((child.match(/noteSiblingSignOut\(\);/g) || []).length, 1);
  assert.equal((shell.match(/clearLocalUser\(\{ quiet: true \}\)/g) || []).length, 4); // Fix 227: sign out and open another company is the third; Fix 294: the no-session check
  assert.match(login, /clearLocalUser\(\{ quiet: true \}\)/);
});
