// Fix 457: the PostgreSQL package is unpacked without Expand-Archive (broken on some Windows images: "Cannot find an
// overload for ExtractToDirectory and the argument count: 3"), with the two-argument .NET call and tar.exe as fallback.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const src = fs.readFileSync(new URL("./native-package-install.mjs", import.meta.url), "utf8");

test("Fix 457: package unpack uses the two-argument .NET call, then tar.exe, never Expand-Archive", () => {
  assert.doesNotMatch(src, /Expand-Archive/);
  assert.match(src, /\[System\.IO\.Compression\.ZipFile\]::ExtractToDirectory\('\$\{q\(zip\)\}', '\$\{q\(dest\)\}'\)/);
  assert.match(src, /execFile\("tar\.exe", \["-xf", zip, "-C", dest\]/);
});
