// Fix 781: the private PDF copy a phone / office PC gets instead of a file path.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { saveWhatsAppInvoiceAttachment, resolveWhatsAppInvoiceAttachment } from "./pdf-delivery.mjs";

test("a saved PDF copy is found again by its reference, only for the same company", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fix781-"));
  const ref = saveWhatsAppInvoiceAttachment(root, "company-1", Buffer.from("%PDF-1.4 receipt"));
  assert.match(ref, /^wa-invoice:[0-9a-f-]{36}$/);
  const file = resolveWhatsAppInvoiceAttachment(root, "company-1", ref);
  assert.ok(file && fs.readFileSync(file, "utf8").startsWith("%PDF"));
  assert.equal(resolveWhatsAppInvoiceAttachment(root, "company-2", ref), "");
  assert.equal(resolveWhatsAppInvoiceAttachment(root, "company-1", "wa-invoice:../../x"), "");
  fs.rmSync(root, { recursive: true, force: true });
});
