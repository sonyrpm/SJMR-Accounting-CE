import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import * as jsx from "react/jsx-runtime";
import { chromium } from "playwright";
import * as partyDetails from "../src/lib/party-details.ts";

const root = process.env.SJMR_DIALOG_TEST_SOURCE_ROOT || path.resolve(import.meta.dirname, "..");
function load(file, deps, extra = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, file), "utf8"), { fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText, { exports, require: name => deps[name], ...extra });
  return exports;
}
function nodes(v) { return Array.isArray(v) ? v.flatMap(nodes) : v && typeof v === "object" ? [v, ...nodes(v.props?.children)] : []; }
function component() {
  const effects = [];
  const previous = { isConnected: true, focus() { this.restored = true; } };
  const document = { activeElement: previous, body: {} };
  const api = load("src/components/ui.tsx", { react: { useId: () => "dialog-title", useRef: () => ({ current: null }), useEffect: fn => effects.push(fn) }, "react-dom": { createPortal: children => children }, "react/jsx-runtime": jsx, "@/lib/utils": { cn: (...v) => v.filter(Boolean).join(" ") } }, { document, HTMLElement: Object });
  return { ...api, effects, previous, document };
}
test("FormDialog separates fixed controls from scrolling fields and closes from its header", () => {
  const c = component(); let closed = 0;
  const fields = jsx.jsx("input", { value: "Unsaved name" }), footer = jsx.jsx("button", { children: "Save" });
  const tree = c.FormDialog({ title: "New customer", onClose: () => closed++, children: fields, footer });
  const panel = nodes(tree).find(n => n.props.role === "dialog");
  assert.equal(panel.props["aria-labelledby"], "dialog-title");
  const slots = panel.props.children;
  assert.deepEqual(Array.from(slots, n => n.type), ["header", "div", "footer"]);
  assert.equal(slots[1].props.children.props.children, fields); assert.equal(slots[2].props.children, footer);
  nodes(slots[0]).find(n => n.props["aria-label"] === "Close New customer").props.onClick();
  assert.equal(closed, 1);
  const currentTarget = {};
  panel.props.onKeyDown({ key: "Escape", target: { closest: () => currentTarget }, currentTarget, stopPropagation() {} });
  assert.equal(closed, 2);
  const cleanup = c.effects[0](); cleanup(); assert.equal(c.previous.restored, true);
});
test("busy form prevents header/Escape closing and disables its fields", () => {
  const c = component(); let closed = 0;
  const tree = c.FormDialog({ title: "Vendor", busy: true, onClose: () => closed++, children: "Fields", footer: "Saving" });
  const panel = nodes(tree).find(n => n.props.role === "dialog");
  assert.equal(nodes(tree).find(n => n.type === "fieldset").props.disabled, true);
  assert.equal(nodes(tree).find(n => n.props["aria-label"] === "Close Vendor").props.disabled, true);
  const target = {}; panel.props.onKeyDown({ key: "Escape", target: { closest: () => target }, currentTarget: target });
  assert.equal(closed, 0);
});
test("keyboard Tab wraps within the form instead of reaching the underlying screen", () => {
  const c = component(), tree = c.FormDialog({ title: "Item", onClose() {}, children: "Fields", footer: "Actions" });
  const panel = nodes(tree).find(n => n.props.role === "dialog");
  let focused = "";
  const controls = ["first", "last"].map(name => ({ getClientRects: () => [1], focus: () => { focused = name; } }));
  const currentTarget = { querySelectorAll: () => controls };
  c.document.activeElement = controls[1];
  panel.props.onKeyDown({ key: "Tab", target: { closest: () => currentTarget }, currentTarget, preventDefault() {} });
  assert.equal(focused, "first");
  c.document.activeElement = controls[0];
  panel.props.onKeyDown({ key: "Tab", shiftKey: true, target: { closest: () => currentTarget }, currentTarget, preventDefault() {} });
  assert.equal(focused, "last");
});
test("all optional party fields are visible in three simple labelled sections", () => {
  let updated;
  const { PartyDetailsFields } = load("src/components/party-details-fields.tsx", { "react/jsx-runtime": jsx, "@/components/ui": { Field: "label", Input: "input" }, "@/lib/party-details": partyDetails });
  const tree = PartyDetailsFields({ value: partyDetails.readPartyDetails(), onChange: value => { updated = value; } });
  assert.equal(nodes(tree).filter(n => n.type === "h4").length, 3);
  assert.equal(nodes(tree).filter(n => n.type === "details").length, 0);
  const inputs = nodes(tree).filter(n => n.type === "input");
  assert.equal(inputs.length, partyDetails.PARTY_DETAIL_FIELDS.length);
  inputs[0].props.onChange({ target: { value: "Legal name" } }); assert.equal(updated.legal_name, "Legal name");
});

test("dialog geometry at compact desktop and phone sizes", { skip: !fs.existsSync(chromium.executablePath()) && "Chromium is unavailable" }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const css = fs.readFileSync(path.join(root, "src/styles.css"), "utf8");
    const guard = css.slice(css.indexOf("/* Dialog viewport safety"));
    for (const size of [{ width: 1156, height: 650 }, { width: 800, height: 450 }, { width: 390, height: 600 }]) {
      const page = await browser.newPage({ viewport: size });
      await page.setContent(`<style>body{margin:0}*{box-sizing:border-box}${guard}</style><div class="sjmr-form-dialog-overlay"><div class="sjmr-form-dialog"><header class="sjmr-form-dialog-header">New customer<button id="close">Close</button></header><div class="sjmr-form-dialog-body"><fieldset class="sjmr-form-dialog-fields"><div style="height:1800px">Fields</div><input id="last"></fieldset></div><footer class="sjmr-form-dialog-actions"><button id="cancel">Cancel</button><button id="save">Save</button></footer></div></div>`);
      for (const id of ["close", "cancel", "save"]) {
        const box = await page.locator(`#${id}`).boundingBox(); assert.ok(box && box.y >= 0 && box.y + box.height <= size.height);
      }
      await page.locator("#last").scrollIntoViewIfNeeded();
      const box = await page.locator("#last").boundingBox(); assert.ok(box.y >= 0 && box.y + box.height <= size.height);
      await page.close();
    }
  } finally { await browser.close(); }
});
