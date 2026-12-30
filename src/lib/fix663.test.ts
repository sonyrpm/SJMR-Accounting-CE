import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { INVOICE_LAYOUTS } from "./invoice-theme.ts";

// The Banded and Formal looks of Fix 663 were replaced by Modern Lines and Modern Number (CE Fix 9). Their saved names stay, so an old company opens.
test("the old Banded and Formal rules are gone, and their saved names open the new layouts", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /Fix 663:/);
  assert.equal(INVOICE_LAYOUTS.find((l) => l.id === "banded")?.label, "Modern Lines");
  assert.equal(INVOICE_LAYOUTS.find((l) => l.id === "formal")?.label, "Modern Number");
});
