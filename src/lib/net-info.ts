/**
 * Fix 765: what the main PC says about sign-ins (`/__desktop/network`). The Network screen and the Users & access screen both read it,
 * so the types and the three calls live here once. Nothing about the answers changed.
 */
import { useCallback, useEffect, useState } from "react";
import { netSessionId } from "@/lib/local-auth";
import { formatPcTime } from "@/lib/pc-time";

export type NetLog = {
  at?: string;
  ip?: string;
  action?: string;
  file?: string;
  module?: string;
  user?: string;
  name?: string;
  loginAt?: string;
};
export type OnlineUser = {
  seatId?: string;
  username?: string;
  name?: string;
  ip?: string;
  role?: string;
  via?: string;
  app?: string;
  loginAt?: string;
  lastSeen?: string;
  lastActive?: string;
  status?: string;
};
export type NetInfo = {
  ok?: boolean;
  enabled?: boolean;
  openPdfOnServer?: boolean;
  autoSignout?: { enabled?: boolean; hours?: number };
  rememberSignIn?: { enabled?: boolean; hours?: number };
  oneLoginPerUser?: boolean;
  takeoverIdleMinutes?: number;
  port?: number;
  urls?: string[];
  hint?: string;
  log?: NetLog[];
  online?: OnlineUser[];
  seatsUsed?: number;
  maxClients?: number;
  timeZone?: string;
  note?: string;
  error?: string;
  pendingShare?: string;
  lanRestart?: boolean;
  vpnConfigSelf?: boolean;
};

export function splitPc(iso: string | undefined, zone: string) {
  const text = formatPcTime(iso, zone);
  if (text === "—") return { date: "—", time: "" };
  const [date, time] = text.split(" ");
  return { date, time: time || "" };
}

export function appLines(app?: string) {
  const text = app || "—";
  const at = text.indexOf(" on ");
  if (at < 0) return { name: text, where: "" };
  return { name: text.slice(0, at), where: text.slice(at + 4) };
}

const sessionHeader = (): Record<string, string> => {
  const sid = netSessionId();
  return sid ? { "x-sjmr-net-session": sid } : {};
};

/** Reads the network / sign-in state from the main PC (the same two addresses the Network screen always used). */
export async function fetchNetInfo(): Promise<NetInfo> {
  const r = await fetch("/__desktop/network", { cache: "no-store", headers: sessionHeader() });
  if (r.ok) return (await r.json()) as NetInfo;
  const lan = await fetch("/__desktop/lan", { cache: "no-store" });
  if (!lan.ok) throw new Error("Start SJMR Accounting on the main PC.");
  return (await lan.json()) as NetInfo;
}

/** Saves one or more network / sign-in settings on the main PC. */
export async function saveNetPatch(patch: Record<string, unknown>): Promise<NetInfo> {
  const r = await fetch("/__desktop/lan-toggle", {
    method: "POST",
    headers: { "content-type": "application/json", ...sessionHeader() },
    body: JSON.stringify(patch),
  });
  const j = (await r.json()) as NetInfo;
  if (!r.ok) throw new Error(j.error || "Could not save");
  return j;
}

/** Ends one signed-in device (a client seat) from the main PC. */
export async function signOutDevice(seatId: string): Promise<void> {
  const headers: Record<string, string> = { "content-type": "application/json", ...sessionHeader() };
  try {
    const superSession = window.sessionStorage.getItem("sjmr.superadmin-session") || "";
    if (superSession) headers["x-sjmr-superadmin-session"] = superSession;
  } catch {
    /* no extra session */
  }
  const office = (window as Window & { sjmrOffice?: { hostPdfToken?: () => Promise<string> } }).sjmrOffice;
  if (office?.hostPdfToken) {
    try {
      const token = String((await office.hostPdfToken()) || "");
      if (token) headers["x-sjmr-host-token"] = token;
    } catch {
      /* the main PC token is missing */
    }
  }
  const r = await fetch("/__desktop/session-signout", { method: "POST", headers, body: JSON.stringify({ seatId }) });
  const j = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new Error(j.error || "Could not sign that device out");
}

/** The sign-in state, refreshed every `pollMs` while the screen is open. An error is kept as text (the screen shows it or ignores it). */
export function useNetInfo(pollMs = 15000) {
  const [info, setInfo] = useState<NetInfo | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const reload = useCallback(async (show = false) => {
    if (show) setLoading(true);
    try {
      setInfo(await fetchNetInfo());
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read sign-in state");
    } finally {
      if (show) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload(true);
    const t = window.setInterval(() => void reload(false), pollMs);
    const onOwner = () => void reload(false);
    window.addEventListener("sjmr-network-refresh", onOwner);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("sjmr-network-refresh", onOwner);
    };
  }, [reload, pollMs]);
  return { info, error, loading, reload, setInfo };
}
