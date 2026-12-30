import { FALLBACK_BRANDING, type PublicBranding } from "@/lib/branding";
import { isSuperAdminId } from "@/lib/super-admin";

const SESSION_KEY = "sjmr-branding-session";

export function brandingSessionId() {
  if (typeof window === "undefined") return "";
  try {
    return sessionStorage.getItem(SESSION_KEY) || "";
  } catch {
    return "";
  }
}

function rememberSession(id: string) {
  try {
    if (id) sessionStorage.setItem(SESSION_KEY, id);
    else sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* session storage can be blocked */
  }
}

export async function loadPublicBranding(): Promise<PublicBranding> {
  try {
    const res = await fetch("/__desktop/branding", { cache: "no-store" });
    if (!res.ok) return FALLBACK_BRANDING;
    const body = (await res.json()) as Partial<PublicBranding>;
    return {
      vendor: String(body.vendor || FALLBACK_BRANDING.vendor),
      email: String(body.email || FALLBACK_BRANDING.email),
      phone: String(body.phone || ""),
      website: String(body.website || ""),
      mustRotate: body.mustRotate !== false,
      version: body.version ? String(body.version) : null,
    };
  } catch {
    return FALLBACK_BRANDING;
  }
}

export async function ensureBrandingSession(userId: string | null | undefined) {
  if (!isSuperAdminId(userId)) return "";
  const existing = brandingSessionId();
  if (existing) return existing;
  const res = await fetch("/__desktop/branding-session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId }),
  });
  const body = (await res.json().catch(() => ({}))) as { sessionId?: string; error?: string };
  if (!res.ok || !body.sessionId) throw new Error(body.error || "Not allowed.");
  rememberSession(body.sessionId);
  return body.sessionId;
}

export async function postBranding(payload: Record<string, unknown>) {
  const res = await fetch("/__desktop/branding", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || body.ok === false) {
    if (res.status === 403) rememberSession("");
    throw new Error(body.error || "Not allowed.");
  }
  rememberSession(brandingSessionId());
  return body;
}
