import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerUnsaved, hasUnsaved, canSaveUnsaved, saveAllUnsaved } from "./unsaved.ts";

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("Fix 785: Save & leave is offered only when every screen with changes can save", async () => {
  let a = true;
  let saved = 0;
  const off1 = registerUnsaved("a", () => a, async () => { saved++; a = false; return true; });
  assert.equal(hasUnsaved(), true);
  assert.equal(canSaveUnsaved(), true);
  const off2 = registerUnsaved("b", () => true); // no save callback (like the invoice form)
  assert.equal(canSaveUnsaved(), false);
  off2();
  assert.equal(canSaveUnsaved(), true);
  assert.equal(await saveAllUnsaved(), true);
  assert.equal(saved, 1);
  assert.equal(hasUnsaved(), false);
  assert.equal(canSaveUnsaved(), false); // nothing dirty = nothing to offer
  off1();
});

test("Fix 785: a failed save keeps the dialog (nothing is dropped)", async () => {
  const off = registerUnsaved("c", () => true, async () => false);
  assert.equal(await saveAllUnsaved(), false);
  off();
  const off2 = registerUnsaved("d", () => true, async () => { throw new Error("x"); });
  assert.equal(await saveAllUnsaved(), false);
  assert.equal(hasUnsaved(), true);
  off2();
});

test("Fix 785: screens and dialog are wired", () => {
  const shell = src("../components/app-shell.tsx");
  assert.match(shell, /canSaveUnsaved\(\)/);
  assert.match(shell, /saveAllUnsaved\(\)/);
  assert.match(shell, /Save &(amp;)? ?leave|Save & leave/);
  const design = src("../routes/_authed/invoice-design.tsx");
  assert.match(design, /registerUnsaved\("voucher-design", \(\) => Object\.keys\(voucherBases\.current\)\.length > 0, \(\) => saveAllVouchersRef\.current\(\)\)/);
  assert.match(design, /rebaseVoucherDrafts\(next\)/);
  const settings = src("../routes/_authed/settings.tsx");
  assert.match(settings, /useAutoSave\("settings-page"/); // Fix 927: saved by itself before the page is left
});

test("Fix 785: receipts and payment vouchers never print another person's picture", () => {
  const s = src("./server/user-signature.ts");
  assert.match(s, /signature_user_own: true/);
});
