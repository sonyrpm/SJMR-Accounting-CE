export const DEFAULT_SOFTWARE_NAME = "SJMR Accounting";
export const DEFAULT_SOFTWARE_ICON = "/sjmr-icon.png";
export const DEFAULT_VENDOR_NAME = "sonyrpm";
export const DEFAULT_SUPPORT_EMAIL = "info@sjmrsoft.com";

export function splitSoftwareName(name?: string | null) {
  const full = (name || DEFAULT_SOFTWARE_NAME).replace(/\s+/g, " ").trim() || DEFAULT_SOFTWARE_NAME;
  const m = full.match(/^(.*?)(?:\s*\(([^)]+)\)\s*)?$/);
  return {
    title: (m?.[1] || full).trim(),
    badge: (m?.[2] || "").trim(),
    full,
  };
}

export function brandingAttribution(productName?: string | null, vendor?: string | null, year = new Date().getFullYear()) {
  const product = String(productName || DEFAULT_SOFTWARE_NAME).replace(/\s+/g, " ").trim() || DEFAULT_SOFTWARE_NAME;
  let who = String(vendor || DEFAULT_VENDOR_NAME).replace(/\s+/g, " ").trim() || DEFAULT_VENDOR_NAME;
  who = who.replace(/^(?:©\s*)+/u, "").trim() || DEFAULT_VENDOR_NAME;
  const yr = Number.isFinite(Number(year)) ? Math.trunc(Number(year)) : new Date().getFullYear();
  return `${product} · © ${yr} ${who}. Licensed under GPL-3.0-only.`;
}

export type PublicBranding = {
  vendor: string;
  email: string;
  phone: string;
  website: string;
  mustRotate: boolean;
  version: string | null;
};

export const FALLBACK_BRANDING: PublicBranding = {
  vendor: DEFAULT_VENDOR_NAME,
  email: DEFAULT_SUPPORT_EMAIL,
  phone: "",
  website: "",
  mustRotate: true,
  version: null,
};
