import assert from "node:assert/strict";
import test from "node:test";
import { AutoSaver, isTypingBox, type Values } from "./auto-save.ts";
import { settingsBatches, settingsSavePayload } from "./settings-save.ts";
import { answerDiscard, askDiscard, discardAsk, hasUnsaved, registerUnsaved } from "./unsaved.ts";

// Fix 927: settings save by themselves. The engine without any screen.
const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
function start(kept: Values, over: Partial<ConstructorParameters<typeof AutoSaver>[0]> = {}) {
  const calls: Array<{ keys: string[]; values: Values; base: Values }> = [];
  const saver = new AutoSaver({ keepMs: 40, send: async (keys, values, base) => { calls.push({ keys, values, base }); await wait(5); }, ...over });
  saver.load(kept);
  return { saver, calls };
}

test("a switch is saved at once and can be undone; a text waits until its box is left", async () => {
  const { saver, calls } = start({ on: false, phone: "1" });
  saver.change({ on: true });
  await saver.settle();
  assert.deepEqual(calls.map((c) => [c.keys, c.values.on]), [[["on"], true]]);
  assert.equal(saver.markAt("on"), true);
  saver.change({ phone: "12" }, { typing: true });
  await wait(15);
  assert.equal(calls.length, 1, "still typing");
  saver.change({ phone: "123" }, { typing: true });
  saver.release();
  await saver.settle();
  assert.deepEqual([calls[1].keys, calls[1].values.phone, calls[1].base.phone], [["phone"], "123", "1"]);
  saver.undo("phone");
  assert.equal(saver.values.phone, "1");
  await saver.settle();
  assert.equal(calls[2].values.phone, "1");
  await wait(60);
  assert.equal(saver.markAt("phone"), false, "the note goes away by itself");
  saver.change({ phone: "9" }, { typing: true });
  saver.change({ phone: "1" }, { typing: true });
  saver.release();
  await saver.settle();
  assert.equal(calls.length, 3, "typed back to the saved value: nothing to save");
});

test("changes made while a save is running are saved after it, and a half typed text is not sent with it", async () => {
  const { saver, calls } = start({ a: false, b: false, c: "" });
  saver.change({ a: true });
  await wait(1);
  saver.change({ b: true });
  saver.change({ c: "hal" }, { typing: true });
  saver.change({ a: false });
  await wait(40);
  assert.deepEqual(calls.map((c) => c.keys), [["a"], ["a"], ["b"]].sort((x, y) => calls.findIndex((c) => c.keys[0] === x[0]) - calls.findIndex((c) => c.keys[0] === y[0])));
  assert.equal(calls.filter((c) => c.keys[0] === "a").at(-1)?.values.a, false, "the last choice wins");
  assert.ok(calls.every((c) => c.values.c === ""), "the text somebody is typing is not sent");
  assert.equal(saver.values.c, "hal");
  assert.deepEqual([saver.kept.a, saver.kept.b, saver.dirtyKeys()], [false, true, ["c"]]);
});

test("a refused text stays with the reason and does not hold the others; a refused choice goes back", async () => {
  let ok = false;
  const sent: string[][] = [];
  const { saver } = start({ trn: "100", phone: "1", stock: "WARN" }, {
    send: async (keys) => { sent.push(keys); if (!ok && (keys.includes("trn") || keys.includes("stock"))) throw new Error("no."); },
  });
  saver.change({ trn: "12" }, { typing: true });
  saver.change({ phone: "2" }, { typing: true });
  assert.equal(await saver.settle(), false);
  assert.deepEqual([saver.values.trn, saver.errorAt("trn"), saver.kept.phone, saver.problems()], ["12", "no.", "2", [["trn", "no."]]]);
  saver.release();
  await wait(10);
  assert.equal(sent.length, 2, "the same refused text is not sent again and again");
  saver.change({ stock: "BLOCK" });
  await saver.settle();
  assert.deepEqual([saver.values.stock, saver.errorAt("stock")], ["WARN", "no."]);
  assert.deepEqual(saver.problems().map(([key]) => key), ["trn"], "a choice that went back is not waiting");
  ok = true;
  assert.equal(await saver.retry(), true);
  assert.deepEqual([saver.kept.trn, saver.errorAt("trn"), saver.dirty], ["12", "", false]);
  saver.change({ trn: "x" }, { typing: true });
  saver.discard();
  assert.deepEqual([saver.values.trn, saver.dirty], ["12", false]);
});

test("settings read again keep what is not saved yet; a value from the server replaces what was sent; two values of one click go together", async () => {
  const { saver, calls } = start({ a: "1", b: "1", low: false, block: false }, { send: async (keys, values, base) => { calls.push({ keys, values, base }); return { ...values, a: "CLEAN" }; } });
  saver.change({ a: "draft" }, { typing: true });
  saver.load({ a: "2", b: "2", low: false, block: false });
  assert.deepEqual([saver.values.a, saver.values.b], ["draft", "2"]);
  await saver.settle();
  assert.equal(calls[0].base.a, "1", "the main PC can see that another window changed it meanwhile");
  assert.equal(saver.values.a, "CLEAN");
  saver.change({ low: true, block: true }, { at: "rule" });
  await saver.settle();
  assert.deepEqual(calls[1].keys.sort(), ["block", "low"]);
  assert.equal(saver.markAt("rule"), true);
  saver.change({ low: false }, { at: "low" });
  await saver.settle();
  assert.equal(saver.markAt("rule"), false, "the older Undo would take the newer change away");
  saver.accept({ b: "3" });
  assert.deepEqual([saver.kept.b, saver.dirty], ["3", false]);
});

test("before the saved values were read nothing can be changed or saved", async () => {
  const calls: string[][] = [];
  const saver = new AutoSaver({ send: async (keys) => { calls.push(keys); } });
  saver.change({ on: true });
  await saver.settle();
  assert.deepEqual([calls, saver.values, saver.dirty], [[], {}, false]);
  saver.load({ on: false, number: "971" });
  assert.equal(saver.values.number, "971");
});

test("an emptied number box is nothing to save", async () => {
  const { saver, calls } = start({ days: 3 }, { drop: (key, value) => key === "days" && value === "" });
  saver.change({ days: "" }, { typing: true });
  assert.equal(await saver.settle(), true);
  assert.deepEqual([calls.length, saver.values.days], [0, 3]);
});

test("which settings go together", () => {
  assert.deepEqual(settingsBatches(["phone", "invoice_prefix", "receipt_prefix", "vat_trn", "state_code"]), [["vat_trn", "state_code"], ["phone"], ["invoice_prefix"], ["receipt_prefix"]]);
  assert.deepEqual(settingsBatches(["invoice_prefix", "numbering_mode", "receipt_prefix"]), [["numbering_mode", "invoice_prefix", "receipt_prefix"]], "Yearly needs {FY} in the prefixes: one save");
  const values = { phone: "1", invoice_prefix: "INV/", numbering_mode: "YEARLY", receipt_prefix: "RV", coh_xlsx_path: "C:/a.xlsx", coh_cash_sheet: "C", coh_pdc_sheet: "P", cash_accounts: "", module_flags: "{}" };
  assert.deepEqual(settingsSavePayload(["phone"], values, { cohAllowed: true }), { phone: "1" });
  assert.deepEqual(settingsSavePayload(["invoice_prefix"], values, { cohAllowed: true }), { invoice_prefix: "INV/", numbering_mode: "YEARLY" });
  assert.deepEqual(settingsSavePayload(["coh_cash_sheet"], values, { cohAllowed: true }), { coh_cash_sheet: "C", coh_xlsx_path: "C:/a.xlsx", coh_pdc_sheet: "P", cash_accounts: "" });
  assert.deepEqual(settingsSavePayload(["module_flags"], values, { cohAllowed: true }), {}, "a Developer switch is never sent from here");
  assert.deepEqual(settingsSavePayload(["coh_layout"], values, { cohAllowed: false }), {});
});

test("leaving a screen that saves by itself: it saves first, and asks only when that was refused", async () => {
  let dirty = true, accept = true, saves = 0;
  const off = registerUnsaved("auto-page", () => dirty, async () => { saves += 1; if (accept) dirty = false; return accept; }, true);
  assert.equal(await askDiscard("leave"), true);
  assert.deepEqual([saves, discardAsk()], [1, null], "saved, no question");
  dirty = true;
  accept = false;
  const answer = askDiscard("leave");
  await wait(5);
  assert.ok(discardAsk(), "refused: the question");
  answerDiscard(false);
  assert.equal(await answer, false);
  assert.equal(hasUnsaved(), true);
  off();
});

test("which boxes are typed in", () => {
  for (const [tagName, type, expected] of [["INPUT", "text", true], ["INPUT", "number", true], ["TEXTAREA", "", true], ["INPUT", "checkbox", false], ["INPUT", "file", false], ["SELECT", "", false], ["BUTTON", "", false]] as const) assert.equal(isTypingBox({ tagName, type }), expected, `${tagName} ${type}`);
  assert.equal(isTypingBox({ tagName: "INPUT", type: "number", readOnly: true }), false);
});
