import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("Fix 322: on a phone the Print at office pill moves into the three-dot menu", () => {
  const rows = read("../components/row-actions.tsx");
  assert.match(rows, /const phone = useIsPhone\(\)/);
  assert.match(rows, /phone && officeOk\s*\? \{ key: "office", label: "Print at office"/);
  assert.match(rows, /menuMode=\{phone\} controlRef=\{officeRef\} onAvailable=\{setOfficeOk\}/);
  const office = read("../components/print-at-office.tsx");
  assert.match(office, /\{menuMode \? null : <Button/);
  assert.match(office, /if \(controlRef\) controlRef\.current = \{ start \};/);
  assert.match(office, /onAvailable\?\.\(available\)/);
});
