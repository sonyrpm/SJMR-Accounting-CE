// CE Fix 16: the licence texts of the packages inside the program window travel with the installer.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { thirdPartyLicences } from "./third-party-licences.mjs";

const root = path.resolve(import.meta.dirname, "..");

test("every runtime package is in the licence file, with its own text, and no development-only package", () => {
  const { text, packages, withoutText } = thirdPartyLicences(root);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.ok(packages > 100);
  for (const name of Object.keys(pkg.dependencies)) assert.ok(text.includes(`\n${name} `), name);
  assert.ok(text.includes(fs.readFileSync(path.join(root, "node_modules/react/LICENSE"), "utf8").trim()), "the text itself, not only the name");
  for (const name of ["eslint ", "typescript-eslint "]) assert.ok(!text.includes(`\n${name}`), name);
  assert.ok(withoutText.length < 30, "packages without a licence file are the exception");
  for (const line of withoutText) assert.ok(text.includes(line) && /\([A-Z]/.test(line), line);
});

test("the packer writes it beside the program with the licence of Node.js", () => {
  const pack = fs.readFileSync(path.join(root, "scripts/pack-windows.mjs"), "utf8");
  assert.match(pack, /writeFileSync\(join\(outDir, "THIRD-PARTY-LICENSES\.txt"\), thirdPartyLicences\(ROOT\)\.text\)/);
  assert.match(pack, /"LICENSE"\), join\(OUT_DIR, "LICENSE-Node\.txt"\)/);
});
