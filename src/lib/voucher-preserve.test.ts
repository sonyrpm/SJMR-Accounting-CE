import assert from "node:assert/strict";
import test from "node:test";
import { formatJvLabel, formatVoucherNo, replaceLeadingDocRef, resolveEditedVoucherNo, voucherNoInputValue } from "./voucher-no.ts";
import { suffixOf } from "./doc-sequence.ts";

test("manual width 0 keeps RV-69 and width 5 pads a new suffix", () => {
  assert.equal(formatVoucherNo("69", "RV-", 0), "RV-69");
  assert.equal(formatVoucherNo("69", "RV-", 5), "RV-00069");
  assert.equal(formatVoucherNo("69", "PV-", 0), "PV-69");
  assert.equal(formatVoucherNo("100", "RV-", 2), "RV-100");
  assert.equal(formatVoucherNo("RV-69", "RV-", 5), "RV-69");
  assert.equal(formatVoucherNo("00069", "RV-", 0), "RV-00069");
  assert.equal(formatVoucherNo("Cash", "RV-", 0), "Cash");
});

test("an unchanged receipt suffix is not reformatted", () => {
  const stored = "RV-69";
  const suffix = voucherNoInputValue(stored, "RV-");
  assert.equal(suffix, "69");
  const same = resolveEditedVoucherNo({ stored, submitted: suffix, prefix: "RV-", width: 5 });
  assert.equal(same.no, "RV-69");
  assert.equal(same.unchanged, true);
  const padded = resolveEditedVoucherNo({ stored: "RV-00069", submitted: "00069", prefix: "RV-", width: 0 });
  assert.equal(padded.no, "RV-00069");
  const full = resolveEditedVoucherNo({ stored, submitted: stored, prefix: "RV-", width: 5 });
  assert.equal(full.no, "RV-69");
  const next = resolveEditedVoucherNo({ stored, submitted: "70", prefix: "RV-", width: 0 });
  assert.equal(next.no, "RV-70");
  assert.equal(next.unchanged, false);
  const blank = resolveEditedVoucherNo({ stored, submitted: "  ", prefix: "RV-", width: 0 });
  assert.equal(blank.blank, true);
  const omitted = resolveEditedVoucherNo({ stored, submitted: null, prefix: "RV-", width: 5 });
  assert.equal(omitted.no, stored);
});

test("journal labels and blank prefixes do not invent padding", () => {
  assert.equal(formatJvLabel("JV-69"), "JV-69");
  assert.equal(formatJvLabel("JV JV-0002"), "JV-0002");
  assert.equal(formatJvLabel("JV-1001"), "JV-1001");
  assert.equal(suffixOf("", "69")?.n, 69);
  assert.equal(suffixOf("", "RV-69"), null);
  assert.equal(replaceLeadingDocRef("Receipt RV-69 — Acme", "Receipt", "RV-69", "RV-70"), "Receipt RV-70 — Acme");
  assert.equal(replaceLeadingDocRef("Paid on account", "Receipt", "RV-69", "RV-70"), "Paid on account");
});
