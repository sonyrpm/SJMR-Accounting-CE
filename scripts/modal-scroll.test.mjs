import assert from "node:assert/strict";
import test from "node:test";
import { installModalScrollGuard } from "../src/lib/modal-scroll.ts";

class Element {
  constructor(parentElement = null, options = {}) { Object.assign(this, { parentElement, scrollTop: 0, clientHeight: 100, scrollHeight: 100, scrollLeft: 0, clientWidth: 100, scrollWidth: 100, overflowY: "visible", overflowX: "visible", visible: true }, options); }
  getClientRects() { return this.visible ? [1] : []; }
  contains(target) { for (let el = target; el; el = el.parentElement) if (el === this) return true; return false; }
  // eslint-disable-next-line @typescript-eslint/no-this-alias -- walks up from this element, as DOM closest() does
  closest() { for (let el = this; el; el = el.parentElement) if (el.menu) return el; return null; }
}
function fixture() {
  let roots = [], wheel, refresh, disconnected = false;
  const classes = new Set();
  const doc = { body: {}, querySelectorAll: () => roots, documentElement: { classList: {
    toggle(name, yes) { if (yes) classes.add(name); else classes.delete(name); }, remove: name => classes.delete(name),
  } }, addEventListener(name, callback, options) { assert.equal(name, "wheel"); assert.equal(options.passive, false); wheel = callback; }, removeEventListener(name, callback, capture) { assert.equal(callback, wheel); assert.equal(capture, true); wheel = null; } };
  const win = { Element, getComputedStyle: el => el, MutationObserver: class { constructor(fn) { refresh = fn; } observe() {} disconnect() { disconnected = true; } } };
  const cleanup = installModalScrollGuard(doc, win);
  return { classes, cleanup, get disconnected() { return disconnected; }, setRoots(value) { roots = value; refresh(); }, dispatch(target, deltaY = 100, deltaX = 0, ctrlKey = false) {
    let prevented = false; wheel({ target, deltaY, deltaX, ctrlKey, preventDefault() { prevented = true; } }); return prevented;
  } };
}
test("wheel scrolls the open form, never the background or beyond its boundary", () => {
  const f = fixture(), modal = new Element(), body = new Element(modal, { overflowY: "scroll", scrollHeight: 400 }), header = new Element(modal), background = new Element();
  assert.equal(f.dispatch(background), false, "normal screen scrolling is unchanged before a modal opens");
  f.setRoots([modal]); assert.ok(f.classes.has("sjmr-modal-open"));
  assert.equal(f.dispatch(body), false, "native wheel is allowed inside the form");
  assert.equal(f.dispatch(background), true); assert.equal(f.dispatch(header), true);
  body.scrollTop = 300; assert.equal(f.dispatch(body), true, "at the bottom, do not pass the wheel into the background");
  assert.equal(f.dispatch(body, -100), false);
  body.scrollTop = 0; assert.equal(f.dispatch(body, -100), true);
  assert.equal(f.dispatch(background, 100, 0, true), false, "Ctrl+wheel zoom remains available");
  f.setRoots([]); assert.ok(!f.classes.has("sjmr-modal-open")); assert.equal(f.dispatch(background), false);
  f.cleanup(); assert.ok(f.disconnected);
});
test("nested dialogs keep the lock and portalled dropdowns may still scroll", () => {
  const f = fixture(), first = new Element(), second = new Element();
  f.setRoots([first, second]); f.setRoots([first]); assert.ok(f.classes.has("sjmr-modal-open"));
  const menu = new Element(null, { menu: true, overflowY: "auto", scrollHeight: 500 });
  assert.equal(f.dispatch(menu), false);
  menu.scrollTop = 400; assert.equal(f.dispatch(menu), true);
  const table = new Element(first, { overflowX: "auto", scrollWidth: 600 });
  assert.equal(f.dispatch(table, 0, 100), false, "wide form tables retain horizontal scrolling");
  table.scrollLeft = 500; assert.equal(f.dispatch(table, 0, 100), true);
  f.cleanup(); assert.ok(!f.classes.has("sjmr-modal-open"));
});
test("hidden dialogs do not lock the main screen", () => {
  const f = fixture(); f.setRoots([new Element(null, { visible: false })]); assert.equal(f.classes.size, 0); f.cleanup();
});
