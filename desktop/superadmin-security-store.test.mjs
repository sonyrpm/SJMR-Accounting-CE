import test from "node:test";
import assert from "node:assert/strict";
import { handleSuperAdminSecurityHttp, superAdminSessionProof } from "./superadmin-security-store.mjs";

test("Free has no developer sign-in or session, even on the host", async () => {
  for (const action of ["ensure", "login", "status", "touch", "change-begin"]) {
    const answer = await handleSuperAdminSecurityHttp({ method: "POST", loopback: true, body: { action } });
    assert.equal(answer.status, 404);
    assert.equal(answer.body.ok, false);
  }
  assert.equal(superAdminSessionProof("", "old-session").ok, false);
});
