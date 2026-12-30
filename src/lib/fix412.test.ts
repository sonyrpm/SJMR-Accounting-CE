// Fix 412: the "before round off" row has a short name (English and Arabic) and a show / hide switch.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { BEFORE_ROUND_LABEL, BEFORE_ROUND_LABEL_AR, beforeRoundCaption, defaultRoundOffPolicy, normalizeRoundOffPolicy } from "./round-off.ts";
import { beforeRoundRow } from "./gst-sheet-model.ts";
import type { PrintDoc } from "./invoice-theme.ts";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const doc = (extra: Record<string, unknown> = {}) => ({ totalAmount: 880, roundOffAmount: -0.01, totalBeforeRoundOff: 880.01, ...extra }) as unknown as PrintDoc;

test("the default names are short and the row is shown", () => {
  const p = defaultRoundOffPolicy();
  assert.equal(p.showBefore, true);
  assert.equal(p.beforeLabel, "Before Round Off");
  assert.equal(p.beforeLabelAr, "قبل التقريب");
  assert.ok(!/total/i.test(BEFORE_ROUND_LABEL) && BEFORE_ROUND_LABEL.length <= 16 && BEFORE_ROUND_LABEL_AR.length <= 12);
  // a company saved before this fix has none of the three fields: it gets the defaults
  const old = normalizeRoundOffPolicy(JSON.stringify({ master: true, label: "Round Off" }));
  assert.equal(old.showBefore, true);
  assert.equal(old.beforeLabel, "Before Round Off");
});

test("the company can hide the row and rename it in both languages", () => {
  const p = normalizeRoundOffPolicy(JSON.stringify({ showBefore: false, beforeLabel: "Sub total", beforeLabelAr: "المجموع" }));
  assert.equal(p.showBefore, false);
  assert.equal(p.beforeLabel, "Sub total");
  assert.equal(p.beforeLabelAr, "المجموع");
  assert.equal(normalizeRoundOffPolicy(JSON.stringify({ beforeLabelAr: "المجموع الفرعي" })).beforeLabelAr, "المجموع الفرعي".slice(0, BEFORE_ROUND_LABEL_AR.length));
  assert.equal(normalizeRoundOffPolicy(JSON.stringify({ beforeLabel: "x".repeat(80) })).beforeLabel, "x".repeat(BEFORE_ROUND_LABEL.length));
  assert.equal(normalizeRoundOffPolicy(JSON.stringify({ beforeLabelAr: "ي".repeat(40) })).beforeLabelAr, "ي".repeat(BEFORE_ROUND_LABEL_AR.length));
  const capped = normalizeRoundOffPolicy(JSON.stringify({ beforeLabel: "x".repeat(80), beforeLabelAr: "ي".repeat(40) }));
  assert.ok(beforeRoundCaption(capped, "both").length <= beforeRoundCaption(defaultRoundOffPolicy(), "both").length, "both languages together stay as short as the default line");
  assert.equal(beforeRoundCaption(capped, "en"), capped.beforeLabel);
  assert.equal(beforeRoundCaption(capped, "ar"), capped.beforeLabelAr);
  assert.equal(normalizeRoundOffPolicy(JSON.stringify({ beforeLabel: "  ", beforeLabelAr: "" })).beforeLabel, "Before Round Off");
});

test("the GST sheets get the row only when there is a round off and the switch is on", () => {
  const on = JSON.stringify({ showBefore: true });
  assert.deepEqual(beforeRoundRow({ round_off_policy: on } as never, doc(), 880), { label: "Before Round Off", amount: 880.01 });
  assert.equal(beforeRoundRow({ round_off_policy: JSON.stringify({ showBefore: false }) } as never, doc(), 880), null);
  assert.equal(beforeRoundRow({ round_off_policy: on } as never, doc({ roundOffAmount: 0 }), 880), null);
  // saved figure missing: worked out from the total
  assert.equal(beforeRoundRow({ round_off_policy: on } as never, doc({ totalBeforeRoundOff: null }), 880)?.amount, 880.01);
});

test("every layout reads the policy and no layout keeps the old long text", () => {
  const sheet = read("src/components/print-sheet.tsx");
  assert.ok(!sheet.includes("Total before Round Off") && !sheet.includes("الإجمالي قبل التقريب"));
  assert.ok(sheet.includes("roundPolicy.showBefore") && sheet.includes("roundPolicy.beforeLabel"));
  for (const f of ["gst-tally", "gst-sample1", "gst-zoho", "gst-professional"]) assert.ok(read(`src/components/print/gst/${f}.tsx`).includes("model.beforeRound"), f);
  const panel = read("src/components/round-off-panel.tsx");
  assert.ok(panel.includes("policy.showBefore") && panel.includes("beforeRoundCaption") && panel.includes("maxLength={16}") && panel.includes("maxLength={11}"));
  assert.ok(read("src/components/invoice-form.tsx").includes("lang={settings?.invoice_lang}"));
  assert.ok(read("src/components/purchase-form.tsx").includes("lang={settings?.invoice_lang}"));
});
