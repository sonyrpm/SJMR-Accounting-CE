import assert from "node:assert/strict";
import test from "node:test";
import { parseSiblingOffer } from "./child-session.ts";

const user = { id: "staff-1", displayName: "Ada", primaryEmail: null, profileImageUrl: null, isDevFallback: false };

test("a same-origin offer is accepted only when this window is signed out", () => {
  const offer = parseSiblingOffer(
    { v: 1, type: "offer", user, sessionOnly: true, superSession: "abcDEF1234567890_xyz", netSession: "" },
    { currentUserId: "", signedOutHere: false },
  );
  assert.equal(offer?.user.id, "staff-1");
  assert.equal(offer?.sessionOnly, true);
  assert.equal(offer?.superSession, "abcDEF1234567890_xyz");
  assert.equal(parseSiblingOffer({ v: 1, type: "offer", user, child: "1" }, { currentUserId: "already", signedOutHere: false }), null);
  assert.equal(parseSiblingOffer({ v: 1, type: "offer", user }, { currentUserId: "", signedOutHere: true }), null);
  assert.equal(parseSiblingOffer({ v: 1, type: "offer", user, password: "secret" }, { currentUserId: "", signedOutHere: false }), null);
  assert.equal(parseSiblingOffer({ v: 1, type: "hello" }, { currentUserId: "", signedOutHere: false }), null);
});
