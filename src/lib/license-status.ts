import { licenceModuleOff, licenceModuleOn, licensedModules, setLicenceModuleOff, setLicenceModuleOn, setLicensedModules } from "@/lib/module-flags";

export type LicenseSnap = {
  state?: string;
  canPost?: boolean;
  modules?: string[] | null;
  moduleOff?: string[];
  moduleOn?: string[];
  maxClients?: number;
  maxCompanies?: number;
  expiresAt?: string | null;
  trialEndsAt?: string | null;
  nextCheckAt?: string | null;
  offlineUntil?: string | null;
  installId?: string | null;
  licenseId?: string | null;
  installPwPending?: boolean;
  /** An offline licence (made by the offline licence generator): it never asks the licence server anything. */
  offline?: boolean;
  /** The offline file asked for the online check: the PC reports to the licence server when it has Internet and hears if it was revoked. */
  onlineCheck?: boolean;
  /** A signed unlock for this PC: a trial may then import a licence file. */
  offlineUnlocked?: boolean;
};

export type LicenseAction = { ok?: boolean; error?: string; state?: LicenseSnap; status?: string; reason?: string };

export type OfficeLicense = {
  status: () => Promise<LicenseSnap>;
  activate: (key: string) => Promise<LicenseAction>;
  startTrial: () => Promise<LicenseAction>;
  /** Fix 308: ask the licence administrator to activate this PC (no key, no e-mail). */
  askActivation: (info: { name?: string; email?: string; company?: string; phone?: string }) => Promise<LicenseAction>;
  activationStatus: () => Promise<LicenseAction>;
  refresh: () => Promise<LicenseAction>;
  release: () => Promise<LicenseAction>;
  importFile: () => Promise<LicenseAction>;
};

type Office = { isClient?: boolean; license?: OfficeLicense };

export function officeLicense(): OfficeLicense | null {
  if (typeof window === "undefined") return null;
  const office = (window as Window & { sjmrOffice?: Office }).sjmrOffice;
  if (!office?.license || office.isClient === true) return null;
  return office.license;
}

export function showFirstRunGate(input: { mainPc: boolean; state?: string | null }): boolean {
  return input.mainPc && (input.state || "none") === "none";
}

/** A failed status read must not look like a new installation or expose the database choice. */
export function firstSetupLicenceStep(status: LicenseSnap | null | undefined): "ready" | "activate" | "attention" {
  if (!status?.state) return "attention";
  if (status.state === "none" && !status.licenseId) return "activate";
  if ((status.state === "active" || status.state === "trial") && status.canPost === true) return "ready";
  return "attention";
}

export function licenseStateLabel(state?: string | null): string {
  switch (state) {
    case "active":
      return "Activated";
    case "trial":
      return "Trial";
    case "expired":
      return "Expired";
    case "verify-required":
      return "Verification required";
    case "revoked":
      return "Revoked";
    default:
      return "Not activated";
  }
}

export function maskLicenceId(id?: string | null): string {
  const raw = String(id || "");
  if (!raw) return "";
  if (raw.length <= 4) return raw;
  return `${raw.slice(0, 2)}…${raw.slice(-4)}`;
}

/** Whole days until an instant. Never negative. */
export function daysLeft(iso?: string | null, now = Date.now()): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const days = Math.ceil((at - now) / 86_400_000);
  return days < 0 ? 0 : days;
}

export function expiryLine(state: LicenseSnap, now = Date.now()): string {
  if (!state.expiresAt) return "Permanent";
  const days = daysLeft(state.expiresAt, now);
  const date = String(state.expiresAt).slice(0, 10);
  if (days == null) return date;
  return `${date} · ${days} day${days === 1 ? "" : "s"} left`;
}

export function trialDaysLeft(state: LicenseSnap, now = Date.now()): number | null {
  return daysLeft(state.trialEndsAt || state.expiresAt, now);
}

export function whenLine(iso?: string | null, empty = "Off"): string {
  if (!iso) return empty;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return empty;
  return String(iso).slice(0, 10);
}

export function readOnlyBanner(state?: string | null): string {
  return `Read-only: ${licenseStateLabel(state)}. Open About → Licence.`;
}

export function plainLicenceError(err: unknown): string {
  const msg = (err instanceof Error ? err.message : String(err || "")).replace(/\s+/g, " ").trim();
  if (!msg) return "The licence could not be saved.";
  if (/[A-Za-z]:\\|\\\\|\/(?:[A-Za-z0-9._-]+\/)+|\.lic\b/i.test(msg)) return "The licence could not be saved.";
  return msg;
}

export function booksAlreadyExist(status: { hasCompany?: boolean; invoices?: number; customers?: number; vouchers?: number; purchases?: number } | null): boolean {
  if (!status) return false;
  return Boolean(
    status.hasCompany ||
      Number(status.invoices || 0) > 0 ||
      Number(status.customers || 0) > 0 ||
      Number(status.vouchers || 0) > 0 ||
      Number(status.purchases || 0) > 0,
  );
}

export function shouldSeedVirginBooks(input: {
  mainPc: boolean;
  canPost: boolean;
  books: { hasCompany?: boolean; invoices?: number; customers?: number; vouchers?: number; purchases?: number } | null;
}): boolean {
  return input.mainPc && input.canPost === true && Boolean(input.books) && !booksAlreadyExist(input.books);
}

export function noteLicenceChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event("sjmr-licence-changed"));
}

function rememberLicenceModules(modules: string[] | null | undefined, moduleOff?: string[], moduleOn?: string[]) {
  const off = Array.isArray(moduleOff) ? moduleOff : [];
  const on = Array.isArray(moduleOn) ? moduleOn : [];
  const offBefore = licenceModuleOff();
  const onBefore = licenceModuleOn();
  const onChanged = on.length !== onBefore.length || on.some((key, i) => key !== onBefore[i]);
  if (onChanged) setLicenceModuleOn(on);
  const offChanged = onChanged || off.length !== offBefore.length || off.some((key, i) => key !== offBefore[i]);
  if (offChanged) setLicenceModuleOff(off);
  const next = Array.isArray(modules) ? modules : null;
  const prev = licensedModules();
  if (prev === next && !offChanged) return;
  if (!offChanged && Array.isArray(prev) && Array.isArray(next) && prev.length === next.length && prev.every((key, i) => key === next[i])) return;
  setLicensedModules(next);
  noteLicenceChanged();
}

export async function readLicenceStatus(): Promise<LicenseSnap | null> {
  const office = officeLicense();
  if (office) {
    try {
      const status = await office.status();
      rememberLicenceModules(status?.modules ?? null, status?.moduleOff, status?.moduleOn);
      return status;
    } catch {
      return { state: "none", canPost: false, installId: "" };
    }
  }
  if (typeof fetch === "undefined") return null;
  let net: string;
  try {
    const auth = await import("@/lib/local-auth");
    net = auth.netSessionId();
  } catch {
    net = "";
  }
  const headers: Record<string, string> = net ? { "x-sjmr-net-session": net } : {};
  try {
    const id = window.sessionStorage.getItem("sjmr.superadmin-session") || "";
    if (id) headers["x-sjmr-superadmin-session"] = id;
  } catch {
    /* no Developer session in this window */
  }
  try {
    const res = await fetch("/__desktop/license", {
      cache: "no-store",
      headers,
    });
    if (!res.ok) return null;
    const status = (await res.json()) as LicenseSnap;
    rememberLicenceModules(status?.modules ?? null, status?.moduleOff, status?.moduleOn);
    return status;
  } catch {
    return null;
  }
}

/** Company row and the admin user, after a licence allows writes. Existing passwords are not rewritten. */
export async function seedCompanyAfterLicence(): Promise<void> {
  const { booksStatus } = await import("@/lib/lan-sql");
  if ((await booksStatus())?.firstSetupRequired) return;
  const db = await import("@/lib/local-db");
  const sql = await db.warmupBooks();
  const auth = await import("@/lib/ensure-auth");
  await auth.ensureLocalAdmin(sql, { desktopMain: true });
}
