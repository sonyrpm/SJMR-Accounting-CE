// Community Edition: VPN (Tailscale) is part of the paid edition.
export function tailscaleStatePath() { return ""; }
export function retireTailscaleFiles() {}
export function authUrlAllowed() { return false; }
export function stripForwardedPrivileges(headers) { return headers; }
export async function handleTailscaleRequest() {
  return { status: 410, body: { ok: false, enabled: false, state: "removed", error: "VPN is part of the paid edition." } };
}
