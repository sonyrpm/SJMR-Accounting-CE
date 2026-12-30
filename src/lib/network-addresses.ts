// Community edition: the addresses on Network > LAN, and the help text. The office LAN is built in; access from outside the
// office (WAN) uses the Tailscale app, which the customer installs and runs on the main PC and on each client PC or phone.
// SJMR does not install, start or configure Tailscale.

/** Client PCs and phones signed in at the same time (the main PC does not count). Same number as desktop/license-core.mjs. */
export const COMMUNITY_MAX_CLIENTS = 5;
/** Companies on one main PC. Same number as desktop/license-core.mjs. */
export const COMMUNITY_MAX_COMPANIES = 5;

export const LAN_HELP =
  "Client PCs and phones must be on the same office network (same Wi-Fi or cable). Guest or isolated Wi-Fi blocks them. Windows Firewall must allow SJMR Accounting (setup adds the rule).";

export const WAN_HELP =
  "Need access from outside the office (WAN)? Install the free Tailscale app on the main PC and on every client PC or phone that must connect, and sign in to the same Tailscale account (tailnet) on all of them. Then use the main PC's Tailscale address (it starts with 100.) instead of its office IP. SJMR does not install or control Tailscale; keep it running on the main PC.";

export const ANDROID_HELP =
  "Phones: install the SJMR Accounting Android app, choose the office connection and enter one of the addresses above (for example http://192.168.1.10:18765). Then sign in with your SJMR user name and password.";

export const CLIENT_PC_HELP =
  "Office PCs: open one of the addresses above in a browser, or install SJMR Accounting on that PC and choose Network › This PC › Use this PC as an office client PC.";

export type AddressKind = "lan" | "tailscale";
export type AddressRow = { id: string; label: string; url: string; kind: AddressKind };

/** 100.64.0.0/10 (Tailscale and other carrier-grade NAT addresses). */
export function isTailscaleHost(host: string): boolean {
  const text = String(host || "").trim().toLowerCase();
  if (text.endsWith(".ts.net")) return true;
  const parts = text.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return false;
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  return a === 100 && b >= 64 && b <= 127;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return "";
  }
}

/** LAN addresses first, then Tailscale addresses (shown only while the Tailscale app is running on this PC). */
export function networkAddressRows(input: { lanEnabled: boolean; lanUrls?: string[] }): AddressRow[] {
  if (!input.lanEnabled) return [];
  const lan: AddressRow[] = [];
  const tailscale: AddressRow[] = [];
  const seen = new Set<string>();
  for (const raw of input.lanUrls || []) {
    const url = String(raw || "").trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    if (isTailscaleHost(hostOf(url))) tailscale.push({ id: `ts-${url}`, label: "Tailscale (from outside the office)", url, kind: "tailscale" });
    else lan.push({ id: `lan-${url}`, label: "Office network (LAN)", url, kind: "lan" });
  }
  return [...lan, ...tailscale];
}

export async function copyAddress(url: string, write?: (value: string) => Promise<void>): Promise<void> {
  const put = write || ((value: string) => navigator.clipboard.writeText(value));
  await put(url);
}
