import assert from "node:assert/strict";
import test from "node:test";
import { securityFailureMessage } from "./security-message.ts";

test("a missing preview security route is not reported as a wrong password", () => {
  assert.equal(
    securityFailureMessage({ network: false, electron: false, status: 404, json: false }),
    "SuperAdmin security service unavailable in preview.",
  );
  assert.equal(
    securityFailureMessage({ network: true, electron: false, status: 0, json: false }),
    "SuperAdmin security service unavailable in preview.",
  );
});

test("main PC network failure, wrong password and lockout stay distinct", () => {
  assert.equal(
    securityFailureMessage({ network: true, electron: true, status: 0, json: false }),
    "SuperAdmin security is only available on the main PC.",
  );
  assert.equal(
    securityFailureMessage({ network: false, electron: false, status: 401, json: true, error: "Wrong password" }),
    "Wrong password",
  );
  assert.equal(
    securityFailureMessage({
      network: false,
      electron: true,
      status: 401,
      json: true,
      error: "Too many SuperAdmin attempts. Try again in 10 minutes.",
    }),
    "Too many SuperAdmin attempts. Try again in 10 minutes.",
  );
  assert.equal(
    securityFailureMessage({ network: false, electron: false, status: 401, json: true, error: "" }),
    "SuperAdmin security was not accepted.",
  );
});
