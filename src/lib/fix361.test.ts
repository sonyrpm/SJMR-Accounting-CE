import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { normalizeWhatsAppNumber, WHATSAPP_COUNTRY, whatsappCountry } from "./whatsapp-text.ts";
import { setActiveRegime } from "./tax/meta.ts";

const read = (p: string) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("Fix 361: UAE numbers are read as before (971, no 10-digit rule)", () => {
  setActiveRegime("AE");
  assert.equal(whatsappCountry().code, "971");
  assert.deepEqual(normalizeWhatsAppNumber("0501234567"), { ok: true, digits: "971501234567" });
  assert.deepEqual(normalizeWhatsAppNumber("+971 50 123 4567"), { ok: true, digits: "971501234567" });
  assert.deepEqual(normalizeWhatsAppNumber("00971501234567"), { ok: true, digits: "971501234567" });
  assert.equal(normalizeWhatsAppNumber("971971501234").ok, false, "doubled code");
  // a 10-digit number is not changed for the UAE
  assert.deepEqual(normalizeWhatsAppNumber("5012345678"), { ok: true, digits: "5012345678" });
});

test("Fix 361: an India company reads numbers with 91 (local 10 digits, leading 0, +91, 0091)", () => {
  setActiveRegime("IN");
  try {
    assert.equal(whatsappCountry().code, "91");
    assert.deepEqual(normalizeWhatsAppNumber("9845011104"), { ok: true, digits: "919845011104" });
    assert.deepEqual(normalizeWhatsAppNumber("09845011104"), { ok: true, digits: "919845011104" });
    assert.deepEqual(normalizeWhatsAppNumber("+91 98450 11104"), { ok: true, digits: "919845011104" });
    assert.deepEqual(normalizeWhatsAppNumber("0091-9845011104"), { ok: true, digits: "919845011104" });
    assert.deepEqual(normalizeWhatsAppNumber("919845011104"), { ok: true, digits: "919845011104" });
    // a 10-digit number that happens to start with 91 is still a local number
    assert.deepEqual(normalizeWhatsAppNumber("9123456789"), { ok: true, digits: "919123456789" });
    assert.equal(normalizeWhatsAppNumber("91919845011104").ok, false, "doubled code");
    const bad = normalizeWhatsAppNumber("98a");
    assert.equal(bad.ok, false);
    assert.match(String((bad as { error: string }).error), /919845011104/);
    assert.equal(WHATSAPP_COUNTRY.IN.placeholder, "9198XXXXXXXX");
  } finally {
    setActiveRegime("AE");
  }
});

test("Fix 361: placeholders follow the country and the other GST layouts carry the new blocks", () => {
  assert.doesNotMatch(read("src/routes/_authed/customers.tsx"), /WhatsApp number/, "Community Edition: no WhatsApp fields on customers");
  for (const f of ["gst-sample1", "gst-zoho", "gst-professional", "gst-tally"]) {
    const src = read(`src/components/print/gst/${f}.tsx`);
    // the compact Professional layout draws the IRN as one line and the QR beside the title; the others use the shared strip
    assert.match(src, f === "gst-professional" ? /gp-irnline/ : /EInvoiceStrip/, f);
    assert.match(src, /model\.transport/, f);
  }
});
