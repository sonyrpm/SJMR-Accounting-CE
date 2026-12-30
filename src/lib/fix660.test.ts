// Fix 660: the invoice form must not ask a General company for a default Place of Supply.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

test("the client-side place check is skipped for a General company", () => {
  const src = fs.readFileSync(new URL("../components/invoice-form.tsx", import.meta.url), "utf8");
  const at = src.indexOf("let latest = places;");
  assert.ok(at > 0);
  const head = src.slice(Math.max(0, at - 160), at);
  assert.match(head, /kind === "invoice" && activeRegime\(\) !== "GEN"/);
});
