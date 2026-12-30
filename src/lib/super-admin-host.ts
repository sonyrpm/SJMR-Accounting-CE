export function isLoopbackHost(hostname?: string) {
  const h = String(hostname ?? (typeof window === "undefined" ? "localhost" : window.location.hostname))
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  return !h || h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "0.0.0.0";
}

/** Other office PCs talking to the books over the LAN — SuperAdmin stays on the main PC. */
export function isPrivateOfficeHost(hostname: string) {
  const h = String(hostname || "")
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  if (!h) return false;
  if (h.endsWith(".local")) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
  return false;
}

export function canUseSuperAdminOnHost(hostname: string, isClient?: boolean | null) {
  if (isClient === true) return false;
  if (isClient === false) return true;
  if (isLoopbackHost(hostname)) return true;
  if (isPrivateOfficeHost(hostname)) return false;
  return true;
}
