import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const files = [
  "src/components/print-at-office.tsx",
  "desktop/client-setup.html",
  "desktop/splash.html",
];

test("customer network text does not mention developer settings", () => {
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    assert.equal(/developer/i.test(text), false, file);
  }
});
