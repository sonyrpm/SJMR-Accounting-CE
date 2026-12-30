import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  CUSTOM_LAYOUTS_MAX,
  addCustomLayout,
  cleanLayoutName,
  parseCustomLayouts,
  removeCustomLayout,
  replaceDesign,
  saveCurrent,
  stringifyCustomLayouts,
  switchDesign,
  uniqueLayoutName,
  type DesignState,
} from "./invoice-custom-layouts.ts";
import { layoutFileText, readLayoutFile } from "./invoice-layout-profiles.ts";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const empty: DesignState = { layout: "newcw", profiles: {}, customs: [], activeCustom: "" };

test("added layouts: names are cleaned and never repeat a built-in or another added layout", () => {
  assert.equal(cleanLayoutName('  My <b>"layout"</b>\n  one  '), "My b layout /b one".replace("/b", "/b"));
  assert.equal(cleanLayoutName("x".repeat(80)).length, 40);
  assert.equal(uniqueLayoutName("New CW", []), "New CW 2");
  assert.equal(uniqueLayoutName("", []), "New layout");
  const one = addCustomLayout([], { name: "Hotel", base: "newcw", profile: { invoice_text_size: "large" } });
  assert.ok(one.ok);
  assert.equal(one.added.id, "c1");
  const two = addCustomLayout(one.customs, { name: "hotel", base: "tally", profile: {} });
  assert.ok(two.ok && two.added.id === "c2" && two.added.name === "hotel 2");
  let list = two.customs;
  for (let i = list.length; i < CUSTOM_LAYOUTS_MAX; i += 1) {
    const r = addCustomLayout(list, { name: `L${i}`, base: "newcw", profile: {} });
    assert.ok(r.ok);
    list = r.customs;
  }
  assert.equal(addCustomLayout(list, { name: "one more", base: "newcw", profile: {} }).ok, false);
});

test("saved text is read back safely; damaged entries are dropped", () => {
  const good = addCustomLayout([], { name: "Hotel", base: "newcw", profile: { invoice_text_size: "large", invoice_custom_css: ".a{top:0}" } });
  assert.ok(good.ok);
  const back = parseCustomLayouts(stringifyCustomLayouts(good.customs));
  assert.deepEqual(back, good.customs);
  assert.deepEqual(parseCustomLayouts("not json"), []);
  assert.deepEqual(parseCustomLayouts(""), []);
  const mixed = JSON.stringify([
    { id: "c1", name: "ok", base: "newcw", profile: {} },
    { id: "c1", name: "dup id", base: "newcw", profile: {} },
    { id: "x9", name: "bad id", base: "newcw", profile: {} },
    { id: "c2", name: "", base: "newcw", profile: {} },
    { id: "c3", name: "bad base", base: "nope", profile: {} },
    "text",
  ]);
  assert.deepEqual(parseCustomLayouts(mixed).map((c) => c.id), ["c1"]);
});

test("choosing layouts keeps each one's own values: added layouts never overwrite their base", () => {
  const added = addCustomLayout([], { name: "Hotel", base: "newcw", profile: { invoice_text_size: "large", invoice_custom_css: ".hotel{top:0}" } });
  assert.ok(added.ok);
  let st: DesignState = { ...empty, customs: added.customs };
  // on built-in New CW with its own values on screen
  const onScreen = { invoice_text_size: "small", invoice_custom_css: ".plain{top:0}" };
  let r = switchDesign(st, onScreen, { custom: "c1" });
  st = r.state;
  assert.equal(st.activeCustom, "c1");
  assert.equal(st.layout, "newcw", "an added layout prints with its base layout");
  assert.equal(r.load.invoice_text_size, "large");
  assert.equal(r.load.invoice_custom_css, ".hotel{top:0}");
  assert.equal(st.profiles.newcw?.invoice_text_size, "small", "New CW kept its own values");
  // edit the added layout, then go back to New CW: the edit stays with the added layout
  r = switchDesign(st, { invoice_text_size: "xlarge", invoice_custom_css: ".hotel2{top:0}" }, { builtin: "newcw" });
  st = r.state;
  assert.equal(st.activeCustom, "");
  assert.equal(r.fresh, false);
  assert.equal(r.load.invoice_text_size, "small");
  assert.equal(r.load.invoice_custom_css, ".plain{top:0}");
  assert.equal(st.customs[0].profile.invoice_text_size, "xlarge");
  assert.equal(st.customs[0].profile.invoice_custom_css, ".hotel2{top:0}");
  // a built-in layout opened for the first time starts from the screen values, without another layout's style
  r = switchDesign(st, { invoice_text_size: "medium", invoice_custom_css: ".plain{top:0}" }, { builtin: "tally" });
  assert.equal(r.fresh, true);
  assert.equal(r.load.invoice_text_size, "medium");
  assert.equal(r.load.invoice_custom_css, "");
  // saveCurrent writes to the selected added layout only
  const kept = saveCurrent({ ...st, activeCustom: "c1" }, { invoice_text_size: "vsmall" });
  assert.equal(kept.customs[0].profile.invoice_text_size, "vsmall");
  assert.equal(kept.profiles.newcw?.invoice_text_size, "small");
});

test("delete returns to the base layout; replace goes only into the selected layout", () => {
  const added = addCustomLayout([], { name: "Hotel", base: "tally", profile: { invoice_text_size: "large" } });
  assert.ok(added.ok);
  const st: DesignState = { layout: "tally", profiles: { newcw: { invoice_text_size: "small" } }, customs: added.customs, activeCustom: "c1" };
  const gone = removeCustomLayout(st, "c1");
  assert.deepEqual(gone.customs, []);
  assert.equal(gone.activeCustom, "");
  assert.equal(gone.layout, "tally");
  assert.equal(removeCustomLayout(st, "c9"), st);
  // replace while an added layout is selected: the added layout changes, built-in profiles do not
  const file = { layout: "newcw" as const, profile: { invoice_text_size: "medium", invoice_custom_css: ".f{top:0}" } };
  const rep = replaceDesign(st, { invoice_text_size: "large" }, file);
  assert.equal(rep.activeCustom, "c1");
  assert.equal(rep.layout, "newcw");
  assert.equal(rep.customs[0].base, "newcw");
  assert.equal(rep.customs[0].profile.invoice_custom_css, ".f{top:0}");
  assert.deepEqual(rep.profiles, st.profiles);
  // replace on a built-in layout: only that layout's profile is replaced
  const rep2 = replaceDesign(empty, { invoice_text_size: "large" }, file);
  assert.equal(rep2.profiles.newcw?.invoice_text_size, "medium");
  assert.equal(rep2.activeCustom, "");
});

test("a layout file can carry the layout's name; older files without one still load", () => {
  const text = layoutFileText("newcw", { invoice_text_size: "large" }, "2026-10-10T00:00:00.000Z", 'Hotel "A4"');
  assert.equal(readLayoutFile(text).name, "Hotel A4");
  assert.equal(readLayoutFile(layoutFileText("newcw", { invoice_text_size: "large" }, "2026-10-10T00:00:00.000Z")).name, undefined);
});

test("only the Developer sees layout files, added layouts and the custom style; everyone can still choose a layout", () => {
  const page = read("../routes/_authed/invoice-design.tsx");
  assert.match(page, /const developer = staff\?\.role === "SUPERADMIN"/);
  const gate = page.indexOf("{developer ? (");
  assert.ok(gate > 0);
  for (const label of ["Save layout file", "Add new layout from file", "New layout from this design", "Custom style (template)", "Load style file (.css)"]) {
    const at = page.indexOf(label);
    assert.ok(at > gate, `${label} sits behind the Developer check`);
  }
  assert.equal((page.match(/\{developer \? \(/g) || []).length, 2);
  assert.match(page, /onClick=\{\(\) => chooseCustom\(c\.id\)\}/, "an added layout is a normal choice for every user");
  assert.match(page, /invoice_custom_layouts: stringifyCustomLayouts\(persisted\.customs\)/);
  assert.match(page, /invoice_custom_active: activeCustom/);
  assert.match(page, /data: dropUnchangedShared\(designSettings, previous,/);
  assert.match(page, /data: dropUnchangedShared\(\{\s*\.\.\.designSettings,/);
  const masters = read("./server/masters.ts");
  assert.match(masters, /Layout "\$\{item\.name\}" not saved:/);
  assert.match(masters, /invoice_custom_layouts = \$\$\{params\.length\}/);
  assert.match(masters, /invoice_custom_active = \$\$\{params\.length\}/);
  const mig = read("../../migrations/0062_invoice_custom_css.sql");
  for (const col of ["invoice_custom_css", "invoice_custom_layouts", "invoice_custom_active"]) {
    assert.match(mig, new RegExp(`add column if not exists ${col} text not null default ''`));
    assert.match(read("./books-repair.ts"), new RegExp(`add column if not exists ${col} text not null default ''`));
  }
});
