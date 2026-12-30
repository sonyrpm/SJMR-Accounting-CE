/**
 * Stand-ins for the browser-only modules, used ONLY when the server functions are bundled for the main PC
 * (`scripts/build-server-fns.mjs` points the imports of these modules here). Nothing in the window uses this file.
 *
 * The books server (`desktop/books-server.mjs`) publishes `globalThis.__sjmrFnHost` for the request that is running:
 * who asked, and how to check the Hi-Sec PIN. A function that needs something this file cannot give fails with a plain message
 * (the window keeps running such functions itself until a later step moves them).
 */
import type { Sql } from "@/lib/db";
import { makeFnFactory } from "@/lib/server-fn-core";

type FnHost = {
  profile?: () => { name: string; email: string };
  hiSecStatus?: () => Promise<{ set: boolean; licence: boolean; selfChange: boolean }>;
  hiSecVerify?: (pin: string) => Promise<{ ok: boolean; error: string }>;
  hiSecLicenceSet?: (current: string, pin: string) => Promise<{ ok: boolean; error: string }>;
  whatsApp?: (action: string, body?: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
};

function host(): FnHost {
  const get = (globalThis as { __sjmrFnHost?: () => FnHost | undefined }).__sjmrFnHost;
  return (typeof get === "function" ? get() : undefined) ?? {};
}

function notOnMainPc(what: string): never {
  throw new Error(`${what} is not run by the main PC yet. It still runs in this window.`);
}

/** `@/lib/local-fn` */
export const createLocalFn = makeFnFactory({});

/** `@/lib/auth/middleware` */
export const authMiddleware = {};

/** `@/lib/local-session` */
export function localProfile(): { name: string; email: string } {
  return host().profile?.() ?? { name: "", email: "" };
}

/** `@/lib/lan-sql`: the main PC's own connection is flagged `lanBooks`, so the same office code paths run. */
export function isLanSql(sql: Sql | null | undefined): boolean {
  return Boolean(sql && (sql as { lanBooks?: boolean }).lanBooks);
}

export async function lanHiSecStatus(): Promise<{ set: boolean; licence: boolean; selfChange: boolean }> {
  const h = host().hiSecStatus;
  if (!h) return notOnMainPc("The Hi-Sec status check");
  return h();
}

export async function verifyLanHiSec(pin: string): Promise<{ ok: boolean; error: string }> {
  const h = host().hiSecVerify;
  if (!h) return notOnMainPc("The Hi-Sec PIN check");
  return h(pin);
}

export async function setLanLicenceHiSec(current: string, pin: string): Promise<{ ok: boolean; error: string }> {
  const h = host().hiSecLicenceSet;
  if (!h) return notOnMainPc("Changing the Hi-Sec PIN");
  return h(current, pin);
}

/** `@/lib/db`, `@/lib/local-db` (the main PC hands each request its own connection, see `app-db.ts`) */
export async function getSql(): Promise<Sql> {
  return notOnMainPc("This books action");
}
export async function getLocalSql(): Promise<Sql> {
  return notOnMainPc("This books action");
}
export async function resetLocalSql(): Promise<void> {
  /* the main PC keeps no window connection to forget */
}

/** `@/lib/db-manage` */
export async function listVaultBackups(): Promise<never> {
  return notOnMainPc("The backup list");
}
export async function saveBackupToVault(): Promise<never> {
  return notOnMainPc("Saving a backup");
}

