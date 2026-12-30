import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { enterChoice, registerConfirmDialog, releaseEnter, takeEnter, topConfirmDialog, type KeyTarget } from "./dialog-keys.ts";

const field: KeyTarget = {
  tag: "INPUT",
  inside: true,
  button: false,
  disabled: false,
  cancel: false,
  confirm: false,
  multiline: false,
  openList: false,
};

test("Enter confirms from a field, and activates Cancel when that button is focused", () => {
  assert.equal(enterChoice(field, true), "confirm");
  assert.equal(enterChoice({ ...field, button: true, cancel: true }, true), "cancel");
  assert.equal(enterChoice({ ...field, button: true, confirm: true }, true), "confirm");
  assert.equal(enterChoice({ ...field, button: true, confirm: true }, false), "skip");
  assert.equal(enterChoice(field, false), "skip");
});

test("Enter is left alone in a multiline field or an open list inside the dialog", () => {
  assert.equal(enterChoice({ ...field, multiline: true }, true), "skip");
  assert.equal(enterChoice({ ...field, openList: true }, true), "skip");
  assert.equal(enterChoice({ ...field, tag: "SELECT", openList: true }, true), "skip");
});

test("Enter on a field behind the dialog confirms it and does not follow that field", () => {
  assert.equal(enterChoice({ ...field, inside: false, multiline: true }, true), "confirm");
  assert.equal(enterChoice({ ...field, inside: false, openList: true }, true), "confirm");
  assert.equal(enterChoice({ ...field, inside: false }, false), "skip");
});

test("only the topmost dialog receives Enter", () => {
  const lower = { el: { isConnected: true } as HTMLElement, onConfirm() {}, onCancel() {}, confirmEnabled: () => true, cancelAllowed: () => true };
  const upper = { el: { isConnected: true } as HTMLElement, onConfirm() {}, onCancel() {}, confirmEnabled: () => true, cancelAllowed: () => false };
  const offLower = registerConfirmDialog(lower);
  const offUpper = registerConfirmDialog(upper);
  assert.equal(topConfirmDialog(), upper);
  upper.el = { isConnected: false } as HTMLElement;
  assert.equal(topConfirmDialog(), lower);
  offUpper();
  offLower();
  assert.equal(topConfirmDialog(), null);
});

test("holding Enter does not fire the action again until the key is released", () => {
  let held = false;
  const first = takeEnter(held, false);
  held = first.held;
  assert.equal(first.fire, true);
  const repeat = takeEnter(held, true);
  held = repeat.held;
  assert.equal(repeat.fire, false);
  const stillDown = takeEnter(held, false);
  assert.equal(stillDown.fire, false);
  assert.equal(releaseEnter("Enter"), true);
  held = false;
  assert.equal(takeEnter(held, false).fire, true);
  assert.equal(releaseEnter("a"), false);
});
