import { desktopBackupHeaders } from "@/lib/db-manage";

/** Fix 267: checking an e-invoice with PintLint through this program's main PC and the licence server. */
export type PintFinding = { rule: string; message: string; fix: string; path: string };
export type PintCheck = { ok: true; valid: boolean; errors: PintFinding[]; warnings: PintFinding[]; spec: string } | { ok: false; error: string };
export type PintOffer = { enabled: boolean; max: number; used: number };

async function post(body: unknown, route = "/__desktop/pintlint"): Promise<{ status: number; reply: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await fetch(route, { method: "POST", headers: await desktopBackupHeaders(), body: JSON.stringify(body) });
  } catch {
    throw new Error("Could not reach this program's server. Check that SJMR is running and try again.");
  }
  let reply: Record<string, unknown>;
  try {
    reply = (await res.json()) as Record<string, unknown>;
  } catch {
    reply = {};
  }
  return { status: res.status, reply };
}

let offerCache: { at: number; value: PintOffer } | null = null;

/** Is the check offered to this installation (switched on for the licence, key set)? Asked at most once in 10 minutes; any trouble = not offered. */
export async function pintlintOffer(force = false, now = Date.now()): Promise<PintOffer> {
  if (!force && offerCache && now - offerCache.at < 10 * 60_000) return offerCache.value;
  let value: PintOffer = { enabled: false, max: 0, used: 0 };
  try {
    const { reply } = await post({ action: "status" });
    if (reply.enabled === true) value = { enabled: true, max: Number(reply.max) || 0, used: Number(reply.used) || 0 };
  } catch {
    value = { enabled: false, max: 0, used: 0 };
  }
  offerCache = { at: now, value };
  return value;
}

export function forgetPintlintOffer() {
  offerCache = null;
}

export function checkWithPintlint(xml: string): Promise<PintCheck> {
  return checkXml(xml);
}


async function checkXml(xml: string, route?: string): Promise<PintCheck> {
  try {
    const { status, reply } = await post({ xml }, route);
    if (route === undefined) forgetPintlintOffer();
    if (reply.ok === true && Array.isArray(reply.errors)) {
      return { ok: true, valid: reply.valid === true, errors: reply.errors as PintFinding[], warnings: Array.isArray(reply.warnings) ? (reply.warnings as PintFinding[]) : [], spec: typeof reply.spec === "string" ? reply.spec : "" };
    }
    if (typeof reply.error === "string" && reply.error) return { ok: false, error: reply.error };
    return { ok: false, error: status === 401 ? "Sign in first." : "The check could not be done. Try again later." };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "The check could not be done." };
  }
}
