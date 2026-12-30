import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  brandingAttribution,
  brandingPaths,
  handleBrandingHttp,
  hashBrandingPassword,
  publicBranding,
  validateBrandingFields,
} from "../desktop/branding-store.mjs";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(rootDir, "..");

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sjmr-brand-"));
}

async function session(root) {
  const opened = await handleBrandingHttp({
    root,
    method: "POST",
    pathname: "/__desktop/branding-session",
    body: { userId: "superadmin-local" },
    loopback: true,
    strictLoopback: true,
  });
  assert.equal(opened.status, 200);
  return opened.body.sessionId;
}

test("attribution uses the current year and does not repeat the copyright mark", () => {
  const line = brandingAttribution("SJMR Accounting", "© sonyrpm", 2026);
  assert.equal(line, "SJMR Accounting · © 2026 sonyrpm. Licensed under GPL-3.0-only.");
  assert.equal(line.includes("© ©"), false);
  assert.equal(brandingAttribution("SJMR Accounting", "sonyrpm", 2026).split("SJMR Accounting").length, 2);
});

test("public defaults omit phone and any password material", () => {
  const view = publicBranding(null, { year: 2026, version: null });
  assert.equal(view.vendor, "sonyrpm");
  assert.equal(view.email, "info@sjmrsoft.com");
  assert.equal(view.phone, "");
  assert.equal(view.mustRotate, true);
  assert.equal(view.version, null);
  assert.equal("password" in view, false);
  assert.equal(JSON.stringify(view).includes("pbkdf2"), false);
});

test("validation rejects html and accepts a blank phone", () => {
  assert.match(validateBrandingFields({ vendor: "<b>", email: "info@sjmrsoft.com" }), /HTML/);
  assert.equal(validateBrandingFields({ vendor: "sonyrpm", email: "info@sjmrsoft.com", phone: "", website: "" }), "");
  assert.match(validateBrandingFields({ vendor: "sonyrpm", email: "not-an-email" }), /email/);
});

test("a missing branding file is not created by a read and is outside pgdata", async () => {
  const root = tempRoot();
  const paths = brandingPaths(root);
  assert.equal(paths.record.includes(`${path.sep}books${path.sep}vendor-branding.json`), true);
  assert.equal(paths.record.includes("pgdata"), false);
  const got = await handleBrandingHttp({
    root,
    method: "GET",
    pathname: "/__desktop/branding",
    body: {},
    loopback: true,
    strictLoopback: true,
  });
  assert.equal(got.status, 200);
  assert.equal(got.body.vendor, "sonyrpm");
  assert.equal(fs.existsSync(paths.record), false);
  const backup = fs.readFileSync(path.join(repo, "src", "lib", "local-backup.ts"), "utf8");
  assert.equal(backup.includes("vendor-branding"), false);
});

test("the same new password gets a different salt in two installs", () => {
  const a = hashBrandingPassword("office-brand-pass");
  const b = hashBrandingPassword("office-brand-pass");
  assert.notEqual(a.s, b.s);
  assert.notEqual(a.h, b.h);
  assert.equal(a.kdf, "pbkdf2-sha256");
});

test("anonymous and non-superadmin requests fail before a password is checked", async () => {
  const root = tempRoot();
  const denied = await handleBrandingHttp({
    root,
    method: "POST",
    pathname: "/__desktop/branding",
    body: { action: "save", password: "anything", vendor: "Other", email: "a@b.co" },
    loopback: false,
    strictLoopback: true,
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, "Not allowed.");
  const outsider = await handleBrandingHttp({
    root,
    method: "POST",
    pathname: "/__desktop/branding-session",
    body: { userId: "admin-local" },
    loopback: true,
    strictLoopback: true,
  });
  assert.equal(outsider.status, 403);
  assert.equal(fs.existsSync(brandingPaths(root).record), false);
});

test("a saved branding record survives a second read", async () => {
  const root = tempRoot();
  const paths = brandingPaths(root);
  fs.mkdirSync(paths.books, { recursive: true });
  fs.writeFileSync(
    paths.record,
    JSON.stringify({
      version: 1,
      vendor: "Kept Vendor",
      email: "kept@example.com",
      phone: "+971500000000",
      website: "",
      password: hashBrandingPassword("kept-password-1"),
      bootstrapDisabled: true,
      fails: 0,
      lockedUntil: 0,
      updatedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  const got = await handleBrandingHttp({
    root,
    method: "GET",
    pathname: "/__desktop/branding",
    body: {},
    loopback: true,
    strictLoopback: true,
  });
  assert.equal(got.body.vendor, "Kept Vendor");
  assert.equal(got.body.email, "kept@example.com");
  assert.equal(got.body.phone, "+971500000000");
  assert.equal(got.body.mustRotate, false);
  assert.equal(JSON.stringify(got.body).includes(JSON.parse(fs.readFileSync(paths.record, "utf8")).password.h), false);
});

test("save is blocked until a branding password is set", async () => {
  const root = tempRoot();
  const sessionId = await session(root);
  const saved = await handleBrandingHttp({
    root,
    method: "POST",
    pathname: "/__desktop/branding",
    body: {
      action: "save",
      sessionId,
      password: "not-the-setup-password",
      vendor: "Changed",
      email: "info@sjmrsoft.com",
    },
    loopback: true,
    strictLoopback: true,
  });
  assert.equal(saved.status, 403);
  const again = await handleBrandingHttp({
    root,
    method: "GET",
    pathname: "/__desktop/branding",
    body: {},
    loopback: true,
    strictLoopback: true,
  });
  assert.equal(again.body.vendor, "sonyrpm");
  assert.equal(again.body.mustRotate, true);
});

test("office LAN cannot open a branding session when loopback is required", async () => {
  const root = tempRoot();
  const opened = await handleBrandingHttp({
    root,
    method: "POST",
    pathname: "/__desktop/branding-session",
    body: { userId: "superadmin-local" },
    loopback: false,
    strictLoopback: true,
  });
  assert.equal(opened.status, 403);
});

test("local recovery replaces the hash and keeps the vendor", async () => {
  const root = tempRoot();
  const paths = brandingPaths(root);
  fs.mkdirSync(paths.books, { recursive: true });
  const old = hashBrandingPassword("old-password-99");
  fs.writeFileSync(
    paths.record,
    JSON.stringify({
      version: 1,
      vendor: "Kept Vendor",
      email: "kept@example.com",
      phone: "",
      website: "",
      password: old,
      bootstrapDisabled: true,
      fails: 0,
      lockedUntil: 0,
    }),
  );
  const sessionId = await session(root);
  const remote = await handleBrandingHttp({
    root,
    method: "POST",
    pathname: "/__desktop/branding",
    body: { action: "recover", sessionId, nextPassword: "new-password-99", nextPassword2: "new-password-99" },
    loopback: false,
    strictLoopback: true,
  });
  assert.equal(remote.status, 403);
  const replaced = await handleBrandingHttp({
    root,
    method: "POST",
    pathname: "/__desktop/branding",
    body: { action: "recover", sessionId, nextPassword: "new-password-99", nextPassword2: "new-password-99" },
    loopback: true,
    strictLoopback: true,
  });
  assert.equal(replaced.status, 200);
  assert.equal(replaced.body.vendor, "Kept Vendor");
  const stored = JSON.parse(fs.readFileSync(paths.record, "utf8"));
  assert.equal(stored.bootstrapDisabled, true);
  assert.notEqual(stored.password.h, old.h);
  const stale = await handleBrandingHttp({
    root,
    method: "POST",
    pathname: "/__desktop/branding",
    body: { action: "save", sessionId, password: "old-password-99", vendor: "Nope", email: "kept@example.com" },
    loopback: true,
    strictLoopback: true,
  });
  assert.equal(stale.status, 403);
  assert.equal(JSON.parse(fs.readFileSync(paths.record, "utf8")).vendor, "Kept Vendor");
});

const setupSecret = process.env.BRANDING_BOOTSTRAP_SECRET;

test("setup password rotates once and then stops working", { skip: setupSecret ? false : "setup secret is not in the test process" }, async () => {
  const root = tempRoot();
  const sessionId = await session(root);
  const blocked = await handleBrandingHttp({
    root,
    method: "POST",
    pathname: "/__desktop/branding",
    body: { action: "save", sessionId, password: setupSecret, vendor: "Too Soon", email: "info@sjmrsoft.com" },
    loopback: true,
    strictLoopback: true,
  });
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.error, /before changing/);
  const rotated = await handleBrandingHttp({
    root,
    method: "POST",
    pathname: "/__desktop/branding",
    body: {
      action: "rotate",
      sessionId,
      password: setupSecret,
      nextPassword: "replacement-pass-1",
      nextPassword2: "replacement-pass-1",
    },
    loopback: true,
    strictLoopback: true,
  });
  assert.equal(rotated.status, 200);
  assert.equal(rotated.body.mustRotate, false);
  const stale = await handleBrandingHttp({
    root,
    method: "POST",
    pathname: "/__desktop/branding",
    body: {
      action: "save",
      sessionId,
      password: setupSecret,
      vendor: "Nope",
      email: "info@sjmrsoft.com",
    },
    loopback: true,
    strictLoopback: true,
  });
  assert.equal(stale.status, 403);
  const saved = await handleBrandingHttp({
    root,
    method: "POST",
    pathname: "/__desktop/branding",
    body: {
      action: "save",
      sessionId,
      password: "replacement-pass-1",
      vendor: "Office Vendor",
      email: "desk@example.com",
      phone: "",
      website: "https://example.com",
    },
    loopback: true,
    strictLoopback: true,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.vendor, "Office Vendor");
  assert.equal(saved.body.phone, "");
  const stored = JSON.parse(fs.readFileSync(brandingPaths(root).record, "utf8"));
  assert.equal(stored.bootstrapDisabled, true);
  assert.equal(stored.password.kdf, "pbkdf2-sha256");
  assert.equal(JSON.stringify(stored).includes(String(setupSecret)), false);
  const other = tempRoot();
  const otherSession = await session(other);
  await handleBrandingHttp({
    root: other,
    method: "POST",
    pathname: "/__desktop/branding",
    body: {
      action: "rotate",
      sessionId: otherSession,
      password: setupSecret,
      nextPassword: "replacement-pass-1",
      nextPassword2: "replacement-pass-1",
    },
    loopback: true,
    strictLoopback: true,
  });
  const second = JSON.parse(fs.readFileSync(brandingPaths(other).record, "utf8"));
  assert.notEqual(stored.password.h, second.password.h);
  const audit = fs.readFileSync(brandingPaths(root).audit, "utf8");
  assert.equal(audit.includes(String(setupSecret)), false);
  assert.match(audit, /BRANDING_ROTATE/);
});

test("Fix 191: a saved record that still holds the old default address shows info@sjmrsoft.com", () => {
  const old = ["sjmracc", "gmail.com"].join("@");
  assert.equal(publicBranding({ vendor: "sonyrpm", email: old }).email, "info@sjmrsoft.com");
  assert.equal(publicBranding({ vendor: "sonyrpm", email: old.toUpperCase() }).email, "info@sjmrsoft.com");
  assert.equal(publicBranding({ vendor: "sonyrpm", email: "own@example.com" }).email, "own@example.com");
  assert.equal(publicBranding(null).email, "info@sjmrsoft.com");
});

test("Fix 14: sonyrpm is the owner everywhere: login page, About, setup, documents; the contributor agreement is asked", () => {
  const read = (p) => fs.readFileSync(path.join(repo, p), "utf8");
  assert.equal(publicBranding({ vendor: "Kept Vendor", email: "own@example.com" }).vendor, "Kept Vendor", "an own name stays");
  assert.match(read("src/lib/brand.ts"), /DEFAULT_VENDOR_NAME = "sonyrpm"/);
  for (const file of ["README.md", "COPYRIGHT.md", "FREE-EDITION.md", "THIRD-PARTY-NOTICES.md", "src/components/license-gate.tsx"]) assert.match(read(file), /Copyright © 2026 [^\n]{0,90}sonyrpm/, file);
  for (const file of ["CLA.md", "CONTRIBUTING.md", "COPYRIGHT.md", "README.md", "package.json"]) assert.doesNotMatch(read(file), /SJMR Software/, file);
  assert.match(read("desktop/installer/sjmr-installer.nsi"), /COMPANY_NAME "sonyrpm"/);
  assert.match(read("scripts/pack-windows.mjs"), /"COPYRIGHT\.md", "CLA\.md", "THIRD-PARTY-NOTICES\.md"/);
  const line = "agree to it for this and my later contributions.";
  for (const file of ["CLA.md", ".github/PULL_REQUEST_TEMPLATE.md"]) assert.ok(read(file).includes(line), file);
  assert.match(read("CONTRIBUTING.md"), /\(CLA\.md\)/);
  assert.match(read(".github/CODEOWNERS"), /^\* @sonyrpm$/m);
  assert.ok(read("LICENSE").startsWith("                    GNU GENERAL PUBLIC LICENSE\n                       Version 3, 29 June 2007"), "the licence text itself is not changed");
});

test("Fix 13: package.json names one owner once, and the notices list the versions that are used", () => {
  const read = (p) => fs.readFileSync(path.join(repo, p), "utf8");
  assert.equal(read("package.json").match(/^ {2}"author":/gm).length, 1);
  const lock = JSON.parse(read("package-lock.json")).packages;
  const rows = [...read("THIRD-PARTY-NOTICES.md").matchAll(/^\| ([@\w./-]+) \| (\d[\w.-]*) \|/gm)];
  assert.deepEqual(rows.map((r) => r[1]).sort(), Object.keys(JSON.parse(read("package.json")).dependencies).sort());
  for (const [, name, version] of rows) assert.equal(lock[`node_modules/${name}`]?.version, version, name);
});
