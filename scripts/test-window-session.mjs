// Test support (security fix for /__desktop/fn): the main PC window no longer names its user in the request body; it is the user of
// its own sign-in. Tests that used "host token + userId" get that window's real sign-in from here.
import fs from "node:fs";
import path from "node:path";
import { booksQuery, networkSessionLive, recordLogin } from "../desktop/books-server.mjs";
import { handleSuperAdminSecurityHttp, hashSecret } from "../desktop/superadmin-security-store.mjs";

const cache = new Map();

export async function windowSessionHeaders(userId, root) {
  const key = `${root}:${userId}`;
  const cached = cache.get(key);
  if (cached && (cached["x-sjmr-superadmin-session"] || networkSessionLive(cached["x-sjmr-net-session"]))) return cached;
  let headers = {};
  if (userId === "superadmin-local") {
    const ctx = { root, method: "POST", loopback: true, strictLoopback: true };
    await handleSuperAdminSecurityHttp({ ...ctx, body: { action: "ensure" } });
    const file = path.join(root, "books", "superadmin-security.json");
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!record.passwordHash || record.installPwPending) {
      record.passwordHash = hashSecret("test-window-pass-1");
      record.installPwPending = false;
      fs.writeFileSync(file, JSON.stringify(record));
    }
    const login = await handleSuperAdminSecurityHttp({ ...ctx, body: { action: "login", password: "test-window-pass-1" } });
    if (login.status === 200) headers = { "x-sjmr-superadmin-session": login.body.sessionId };
  } else {
    const rows = await booksQuery("select user_id, username, name, role from staff_users where user_id = $1 limit 1", [userId]);
    const row = rows[0];
    const id = row ? recordLogin({ username: row.username, name: row.name, role: row.role, user_id: row.user_id }, "127.0.0.1", "") : "";
    if (id) headers = { "x-sjmr-net-session": id };
  }
  cache.set(key, headers);
  return headers;
}
