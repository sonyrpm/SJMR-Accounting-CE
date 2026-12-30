import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const server = readFileSync(new URL("../../desktop/books-server.mjs", import.meta.url), "utf8");
const screen = readFileSync(new URL("../routes/_authed/companies.tsx", import.meta.url), "utf8");

test("an administrator on the main PC may delete a demo company only, with no kept copy; the Developer keeps every other power", () => {
  assert.match(server, /const developerCall = actorRole\(req\) === "SUPERADMIN" && requestHostTrusted\(req\);/);
  assert.match(server, /const adminCall = !developerCall && actorRole\(req\) === "ADMIN" && requestHostTrusted\(req\) && url\.pathname === "\/__desktop\/companies\/delete";/);
  assert.match(server, /if \(adminCall && row\.demo !== true && !adminMayAny\) \{[\s\S]*?403/);
  assert.match(server, /adminCall \? \{ keepCopy: row\.demo === true \? false : body\.keepCopy !== false, actor: "Administrator" \}/);
  // the list of kept copies and the purge stay Developer only
  assert.match(server, /"\/__desktop\/companies\/deleted" && method === "GET"\) \{\s+if \(actorRole\(req\) !== "SUPERADMIN"/);
});
