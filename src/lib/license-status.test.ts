import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  booksAlreadyExist,
  daysLeft,
  expiryLine,
  firstSetupLicenceStep,
  licenseStateLabel,
  maskLicenceId,
  plainLicenceError,
  readLicenceStatus,
  readOnlyBanner,
  shouldSeedVirginBooks,
  seedCompanyAfterLicence,
  showFirstRunGate,
  trialDaysLeft,
} from "./license-status.ts";
import { isModuleEnabled, licensedModules, setLicensedModules } from "./module-flags.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("first setup checks saved status before offering a serial or database selection", () => {
  assert.equal(firstSetupLicenceStep({ state: "none", canPost: false }), "activate");
  for (const state of ["active", "trial"]) assert.equal(firstSetupLicenceStep({ state, canPost: true }), "ready");
  for (const state of ["expired", "revoked", "verify-required", "unknown"]) assert.equal(firstSetupLicenceStep({ state, canPost: false, licenseId: "saved-id" }), "attention");
  assert.equal(firstSetupLicenceStep({ state: "active", canPost: false }), "attention");
  assert.equal(firstSetupLicenceStep({ state: "none", licenseId: "saved-id" }), "attention");
  assert.equal(firstSetupLicenceStep(null), "attention");
  assert.equal(firstSetupLicenceStep(undefined), "attention");
});

test("licence labels, days left, and the first-run gate", () => {
  assert.equal(showFirstRunGate({ mainPc: false, state: "none" }), false);
  assert.equal(showFirstRunGate({ mainPc: true, state: "none" }), true);
  assert.equal(showFirstRunGate({ mainPc: true, state: "trial" }), false);
  assert.equal(showFirstRunGate({ mainPc: true, state: "active" }), false);
  assert.equal(licenseStateLabel("active"), "Activated");
  assert.equal(licenseStateLabel("trial"), "Trial");
  assert.equal(licenseStateLabel("expired"), "Expired");
  assert.equal(licenseStateLabel("verify-required"), "Verification required");
  assert.equal(licenseStateLabel("revoked"), "Revoked");
  assert.equal(licenseStateLabel("none"), "Not activated");
  assert.equal(licenseStateLabel(""), "Not activated");
  const now = Date.parse("2026-10-05T00:00:00.000Z");
  assert.equal(daysLeft("2026-10-01T00:00:00.000Z", now), 0);
  assert.equal(daysLeft("2026-10-07T00:00:00.000Z", now), 2);
  assert.equal(daysLeft(null, now), null);
  assert.equal(expiryLine({ expiresAt: null }, now), "Permanent");
  assert.equal(expiryLine({ expiresAt: "2026-10-01T00:00:00.000Z" }, now), "2026-10-01 · 0 days left");
  assert.equal(trialDaysLeft({ trialEndsAt: "2026-10-04T00:00:00.000Z" }, now), 0);
  assert.equal(maskLicenceId("lic-abcdef"), "li…cdef");
  assert.equal(maskLicenceId(""), "");
  assert.equal(readOnlyBanner("expired"), "Read-only: Expired. Open About → Licence.");
  assert.equal(readOnlyBanner("none"), "Read-only: Not activated. Open About → Licence.");
  assert.equal(plainLicenceError("The licence service could not be reached."), "The licence service could not be reached.");
  assert.equal(plainLicenceError("C:\\Books\\license.json"), "The licence could not be saved.");
  assert.equal(booksAlreadyExist(null), false);
  assert.equal(booksAlreadyExist({ hasCompany: false, invoices: 0, customers: 0, vouchers: 0, purchases: 0 }), false);
  assert.equal(booksAlreadyExist({ hasCompany: true, invoices: 0, customers: 0, vouchers: 0, purchases: 0 }), true);
  const empty = { hasCompany: false, invoices: 0, customers: 0, vouchers: 0, purchases: 0 };
  assert.equal(shouldSeedVirginBooks({ mainPc: true, canPost: true, books: empty }), true);
  assert.equal(shouldSeedVirginBooks({ mainPc: true, canPost: false, books: empty }), false);
  assert.equal(shouldSeedVirginBooks({ mainPc: false, canPost: true, books: empty }), false);
  assert.equal(shouldSeedVirginBooks({ mainPc: true, canPost: true, books: { ...empty, hasCompany: true } }), false);
  assert.equal(shouldSeedVirginBooks({ mainPc: true, canPost: true, books: null }), false);
});

test("a licence list hides unlicensed modules and a refresh announces the new list", async () => {
  setLicensedModules(null);
  assert.equal(licensedModules(), null);
  assert.equal(isModuleEnabled("{}", "payroll"), true);
  assert.equal(isModuleEnabled("{}", "invoices"), true);
  assert.equal(isModuleEnabled("{}", "settings"), true);
  assert.equal(isModuleEnabled("{}", "jobs"), true);
  setLicensedModules(["invoices"]);
  assert.equal(isModuleEnabled("{}", "payroll"), false);
  assert.equal(isModuleEnabled('{"payroll":true}', "payroll"), false);
  assert.equal(isModuleEnabled("{}", "invoices"), true);
  assert.equal(isModuleEnabled("{}", "settings"), true);
  assert.equal(isModuleEnabled("{}", "users"), true);
  assert.equal(isModuleEnabled("{}", "backup"), true);
  assert.equal(isModuleEnabled("{}", "database"), true);
  setLicensedModules(null);
  assert.equal(isModuleEnabled("{}", "payroll"), true);
  const events: string[] = [];
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  globalThis.window = {
    dispatchEvent(event: Event) {
      events.push(event.type);
    },
    sjmrOffice: {
      isClient: false,
      license: {
        status: async () => ({ state: "active", canPost: true, modules: ["invoices"] }),
      },
    },
  } as unknown as Window & typeof globalThis;
  try {
    await readLicenceStatus();
    assert.deepEqual(licensedModules(), ["invoices"]);
    assert.deepEqual(events, ["sjmr-licence-changed"]);
    await readLicenceStatus();
    assert.deepEqual(events, ["sjmr-licence-changed"]);
    (globalThis.window as Window & { sjmrOffice?: { isClient?: boolean } }).sjmrOffice = { isClient: true };
    globalThis.fetch = (async () => new Response(JSON.stringify({ state: "active", canPost: true, modules: ["invoices", "payroll"] }), { status: 200 })) as typeof fetch;
    await readLicenceStatus();
    assert.deepEqual(licensedModules(), ["invoices", "payroll"]);
    assert.equal(isModuleEnabled("{}", "payroll"), true);
    assert.equal(events.length, 2);
  } finally {
    setLicensedModules(null);
    globalThis.window = previousWindow;
    globalThis.fetch = previousFetch;
  }
});

test("a module follows the licence and a new company writes no Off flags", () => {
  setLicensedModules(["invoices"]);
  assert.equal(isModuleEnabled('{"pdc":true}', "invoices"), true);
  assert.equal(isModuleEnabled('{"pdc":true}', "pdc"), false);
  assert.equal(isModuleEnabled("{}", "database"), true);
  setLicensedModules(null);
  assert.equal(isModuleEnabled('{"jobs":false,"pdc":false}', "jobs"), true);
  assert.equal(isModuleEnabled('{"jobs":false,"pdc":false}', "pdc"), true);
  assert.equal(isModuleEnabled('{"database":false}', "database"), true);
  setLicensedModules([]);
  assert.equal(isModuleEnabled("{}", "database"), true);
  setLicensedModules(null);
  const auth = read("src/lib/ensure-auth.ts");
  const start = auth.indexOf("export async function applyNewCompanyDefaults");
  const body = auth.slice(start);
  assert.match(body, /allModulesOn\(\)/);
  assert.doesNotMatch(body, /defaultModuleFlags/);
});

test("a remote Developer window sends its Developer session to the books and the licence", async () => {
  const { lanQuery } = await import("./lan-sql.ts");
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const store: Record<string, string> = { "sjmr.superadmin-session": "dev-proof-1" };
  globalThis.window = {
    dispatchEvent() {},
    setTimeout,
    clearTimeout,
    sjmrOffice: { isClient: true },
    sessionStorage: { getItem: (k: string) => store[k] ?? null },
  } as unknown as Window & typeof globalThis;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    seen.push({ url, headers: { ...((init?.headers as Record<string, string>) || {}) } });
    const body = url === "/__desktop/sql" ? { ok: true, rows: [{ n: 1 }] } : { state: "active", canPost: true, modules: null };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  try {
    assert.deepEqual(await lanQuery("select 1 as n"), [{ n: 1 }]);
    const licence = await readLicenceStatus();
    assert.equal(licence?.state, "active");
    assert.equal(seen[0].url, "/__desktop/sql");
    assert.equal(seen[0].headers["x-sjmr-superadmin-session"], "dev-proof-1");
    assert.equal(seen[1].url, "/__desktop/license");
    assert.equal(seen[1].headers["x-sjmr-superadmin-session"], "dev-proof-1");
    // A staff window (no Developer session) sends no Developer header.
    delete store["sjmr.superadmin-session"];
    seen.length = 0;
    await lanQuery("select 1 as n");
    await readLicenceStatus();
    assert.equal(seen[0].headers["x-sjmr-superadmin-session"], undefined);
    assert.equal(seen[1].headers["x-sjmr-superadmin-session"], undefined);
  } finally {
    setLicensedModules(null);
    globalThis.window = previousWindow;
    globalThis.fetch = previousFetch;
  }
});


test("licence activation defers default company seeding while first company setup is required", async () => {
  const previous = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = (async (url: string | URL | Request) => {
    assert.equal(String(url), "/__desktop/books-status");
    reads++;
    return new Response(JSON.stringify({ hasCompany: false, firstSetupRequired: true }));
  }) as typeof fetch;
  try { await seedCompanyAfterLicence(); assert.equal(reads, 1); }
  finally { globalThis.fetch = previous; }
});
