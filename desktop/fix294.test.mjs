// Fix 294: the Android Exit button tells the main PC the user left: the user shows as inactive at once, the sign-in is NOT ended (the next start
// needs no login). A session id that is not the caller's own changes nothing. (Real books server handlers.)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeBooks, handleBooksRequest, initBooks, networkSessionLive, recordLogin, sessionState } from "./books-server.mjs";

const findSessions = (root) => {
  const hit = [path.join(root, "network-sessions.json"), path.join(root, "books", "network-sessions.json")].find((f) => fs.existsSync(f));
  return () => JSON.parse(fs.readFileSync(hit, "utf8"));
};

function httpReq(method, body, headers = {}) {
  return {
    method,
    headers,
    socket: { remoteAddress: "127.0.0.1" },
    on(event, fn) {
      if (event === "data" && body !== undefined) fn(Buffer.from(JSON.stringify(body)));
      if (event === "end") fn();
    },
  };
}
const capture = () => ({ statusCode: 0, body: "", setHeader() {}, end(text) { this.body = text; } });

test("session-away: active before, inactive after, still signed in; a foreign session id changes nothing", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-f294-"));
  fs.mkdirSync(path.join(root, "books"), { recursive: true });
  fs.writeFileSync(path.join(root, "books", "server-functions.json"), '{"mode":"off"}\n');
  const call = async (body, session) => {
    const res = capture();
    await handleBooksRequest(httpReq("POST", body, session ? { "x-sjmr-net-session": session } : {}), res, new URL("http://127.0.0.1/__desktop/session-away"), 8787);
    return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : {} };
  };
  try {
    await initBooks(root);
    const mine = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "ada-1" }, "127.0.0.1", "");
    const other = recordLogin({ username: "bob", name: "Bob", role: "ADMIN", user_id: "bob-1" }, "127.0.0.1", "");
    const sessions = findSessions(root);
    assert.equal(sessionState(sessions()[mine]), "active");
    // a call that names another user's session while presenting its own does nothing
    assert.equal((await call({ sessionId: other }, mine)).status, 200);
    assert.equal(sessionState(sessions()[other]), "active");
    // the real call
    const res = await call({ sessionId: mine }, mine);
    assert.equal(res.status, 200);
    assert.ok(networkSessionLive(mine), "the sign-in is still live: no login needed on the next start");
    assert.equal(sessionState(sessions()[mine]), "idle", "shown as inactive");
    assert.equal(sessionState(sessions()[other]), "active", "nobody else is touched");
  } finally {
    await closeBooks();
  }
});
