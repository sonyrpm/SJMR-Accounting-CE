// Fix 295: the sessions file is cached while unchanged and written atomically; an outside change is seen; the VPN helper restart and the
// client wake-up checks are wired. (Real books server handlers for the sessions part.)
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeBooks, initBooks, networkSessionLive, recordLogin, recordLogout } from "./books-server.mjs";

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
const find = (root) => [path.join(root, "network-sessions.json"), path.join(root, "books", "network-sessions.json")].find((f) => fs.existsSync(f));

test("sessions: live after login, an outside change is seen, a logout ends it, no temporary file is left", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-f295-"));
  fs.mkdirSync(path.join(root, "books"), { recursive: true });
  fs.writeFileSync(path.join(root, "books", "server-functions.json"), '{"mode":"off"}\n');
  try {
    await initBooks(root);
    const a = recordLogin({ username: "ada", name: "Ada", role: "ADMIN", user_id: "ada-1" }, "127.0.0.1", "");
    const b = recordLogin({ username: "bob", name: "Bob", role: "ADMIN", user_id: "bob-1" }, "127.0.0.1", "");
    for (let i = 0; i < 5; i += 1) assert.ok(networkSessionLive(a) && networkSessionLive(b)); // cached reads
    const file = find(root);
    assert.ok(file, "the sessions file exists");
    await new Promise((r) => setTimeout(r, 60)); // older than the 30 ms cache guard
    assert.ok(networkSessionLive(a));
    // someone else changes the file (another tool, a restore): the next read must see it
    const map = JSON.parse(fs.readFileSync(file, "utf8"));
    map[a].logoutAt = new Date().toISOString();
    fs.writeFileSync(file, `${JSON.stringify(map, null, 2)}\n  `);
    assert.equal(networkSessionLive(a), null, "the outside change is seen");
    assert.ok(networkSessionLive(b), "the other session is untouched");
    recordLogout(b, "127.0.0.1");
    assert.equal(networkSessionLive(b), null);
    assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith(".tmp")), [], "no temporary file is left behind");
    JSON.parse(fs.readFileSync(file, "utf8")); // always a whole file
  } finally {
    await closeBooks();
  }
});

test("wiring: atomic write, copy for every reader, probe budgets", () => {
  const books = read("./books-server.mjs");
  assert.match(books, /fs\.renameSync\(tmp, file\);\s*\} catch \{\s*try \{\s*fs\.rmSync\(tmp/);
  assert.match(books, /return structuredClone\(c\.map\)/);
  const lan = fs.readFileSync(new URL("../src/lib/lan-sql.ts", import.meta.url), "utf8");
  assert.match(lan, /opts\?\.attempts \?\? 5/);
  assert.match(lan, /Math\.min\(10_000, 4000 \+ 1500 \* i\)/);
  const client = fs.readFileSync(new URL("../src/lib/server-fn-client.ts", import.meta.url), "utf8");
  assert.match(client, /loadStatusOnce\(12_000\)/);
});
