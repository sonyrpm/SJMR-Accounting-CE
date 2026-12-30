import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import test from "node:test";
import { decidePdfDelivery, hostTokenMatches, resolveWhatsAppInvoiceAttachment, saveWhatsAppInvoiceAttachment, shutdownAllowed } from "./pdf-delivery.mjs";

test("a remote or client request never opens the server viewer", () => {
  const remote = decidePdfDelivery({ openRequested: true, openPdfOnServer: true, hostTrusted: false });
  assert.equal(remote.openOnServer, false);
  assert.equal(remote.includePath, false);
});

test("the server installation can still open its own PDF", () => {
  const local = decidePdfDelivery({ openRequested: false, openPdfOnServer: true, hostTrusted: true });
  assert.equal(local.openOnServer, true);
  assert.equal(hostTokenMatches("abc", "abc"), true);
  assert.equal(hostTokenMatches("abc", "abd"), false);
  assert.equal(hostTokenMatches("", "abc"), false);
});

test("a same-PC client cannot close the books without the host token", () => {
  assert.equal(shutdownAllowed({ loopback: true, hostTrusted: false }), false);
  assert.equal(shutdownAllowed({ loopback: false, hostTrusted: true }), false);
  assert.equal(shutdownAllowed({ loopback: true, hostTrusted: true }), true);
});

import { pdfSaveFolder, safePdfFileName, safePdfModule } from "./pdf-delivery.mjs";
import path from "node:path";

test("WhatsApp invoice attachments keep the original PDF for each save and are scoped to the active company", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-wa-invoice-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = saveWhatsAppInvoiceAttachment(root, "company-a", Buffer.from("%PDF-original"));
  const edited = saveWhatsAppInvoiceAttachment(root, "company-a", Buffer.from("%PDF-edited"));
  assert.notEqual(original, edited);
  assert.match(original, /^wa-invoice:[0-9a-f-]{36}$/);
  const originalFile = resolveWhatsAppInvoiceAttachment(root, "company-a", original);
  assert.equal(fs.readFileSync(originalFile, "utf8"), "%PDF-original");
  assert.equal(fs.readFileSync(resolveWhatsAppInvoiceAttachment(root, "company-a", edited), "utf8"), "%PDF-edited");
  for (const company of ["", "company-b"]) assert.equal(resolveWhatsAppInvoiceAttachment(root, company, original), "");
  assert.equal(resolveWhatsAppInvoiceAttachment(root, "company-a", "wa-invoice:../private"), "");
  assert.equal(resolveWhatsAppInvoiceAttachment(root, "company-a", originalFile), "");
  fs.unlinkSync(originalFile);
  assert.equal(resolveWhatsAppInvoiceAttachment(root, "company-a", original), "");
});

test("Fix 93: a PDF module name is only a folder name", () => {
  assert.equal(safePdfModule("Invoice"), "Invoice");
  assert.equal(safePdfModule("Credit Note"), "Credit Note");
  for (const bad of ["..", "../..", "..\\..", ".", "...", " . ", "", "<>|", "a/../b"]) {
    const name = safePdfModule(bad);
    assert.equal(/[\\/]/.test(name), false, bad);
    assert.equal(/^\.+$/.test(name), false, bad);
    assert.ok(name.length > 0, bad);
  }
  assert.equal(safePdfModule("..") , "Invoice");
  assert.equal(safePdfModule("a/../b"), "a..b");
  assert.equal(safePdfModule("x".repeat(200)).length, 60);
});

test("Fix 93: a PDF file name has no path and no leading dots", () => {
  assert.equal(safePdfFileName("INV-1.pdf"), "INV-1.pdf");
  assert.equal(safePdfFileName("INV-1"), "INV-1.pdf");
  assert.equal(safePdfFileName("page.html"), "page.pdf");
  assert.equal(safePdfFileName("../../x.pdf"), "_.._x.pdf");
  assert.equal(safePdfFileName("..\\..\\boot.ini"), "_.._boot.ini.pdf");
  assert.equal(path.basename(safePdfFileName("a/b/c.pdf")), safePdfFileName("a/b/c.pdf"));
  assert.equal(safePdfFileName("...pdf").startsWith("."), false);
});

test("Fix 93: the PDF folder is the one in Settings, kept inside its PDF_SJMR folder", () => {
  const dataRoot = path.resolve("/data/sjmr");
  const def = pdfSaveFolder({ dataRoot, configured: "", moduleName: "Invoice" });
  assert.deepEqual([def.ok, def.folder], [true, path.join(dataRoot, "PDF_SJMR", "Company", "Invoice")]); // Fix 167: every company has its own folder (no name given = "Company")
  // a full path chosen in Settings gets a PDF_SJMR folder under it
  const abs = pdfSaveFolder({ dataRoot, configured: path.resolve("/pdfs/company"), moduleName: "Receipt" });
  assert.equal(abs.folder, path.join(path.resolve("/pdfs/company"), "PDF_SJMR", "Company", "Receipt"));
  // already named PDF_SJMR: used as it is
  const named = pdfSaveFolder({ dataRoot, configured: path.resolve("/pdfs/PDF_SJMR"), moduleName: "Report" });
  assert.equal(named.folder, path.join(path.resolve("/pdfs/PDF_SJMR"), "Company", "Report"));
  // a relative setting stays inside the data folder
  const rel = pdfSaveFolder({ dataRoot, configured: "MyPdfs", moduleName: "Invoice" });
  assert.equal(rel.folder, path.join(dataRoot, "MyPdfs", "PDF_SJMR", "Company", "Invoice"));
  for (const bad of ["../outside", "..", "a/../../b", "../../etc"]) {
    const res = pdfSaveFolder({ dataRoot, configured: bad, moduleName: "Invoice" });
    assert.equal(res.ok, false, bad);
    assert.match(res.error, /not inside the program data folder/);
  }
  // the module can never climb out of PDF_SJMR
  for (const mod of ["..", "../..", "..\\..\\x", "a/../../b"]) {
    const res = pdfSaveFolder({ dataRoot, configured: "", moduleName: mod });
    assert.equal(res.ok, true, mod);
    assert.ok(res.folder.startsWith(path.join(dataRoot, "PDF_SJMR") + path.sep), `${mod} -> ${res.folder}`);
  }
});

test("Fix 93: the save-pdf route ignores a folder sent in the request", async () => {
  const fs = await import("node:fs");
  const run = fs.readFileSync(new URL("./run.mjs", import.meta.url), "utf8");
  const route = run.slice(run.indexOf('url.pathname === "/__desktop/save-pdf"'), run.indexOf('url.pathname === "/__desktop/printers"'));
  assert.ok(route.length > 500);
  assert.doesNotMatch(route, /body\.pdfRoot|body\.folder/);
  assert.match(route, /select \* from settings where id = 'company' limit 1/);
  assert.match(route, /pdfSaveFolder\(\{ dataRoot, configured, moduleName, companyName \}\)/);
  assert.match(route, /safePdfFileName\(body\.filename\)/);
});
