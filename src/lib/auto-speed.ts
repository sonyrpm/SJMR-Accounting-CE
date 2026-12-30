/**
 * Fix 303: the connection check that runs by itself after sign-in on a phone or another PC (not on the main PC). Pure rules; the screen part is
 * `src/components/speed-notice.tsx`. It sends five tiny requests to the main PC and changes nothing.
 */
import { speedVerdict, type SpeedResult, type SpeedVerdict } from "@/lib/speed-test";

export const AUTO_ON_KEY = "sjmr.auto-speed";
export const AUTO_AT_KEY = "sjmr.auto-speed-at";
/** Not more often than this, even after signing in again. */
export const AUTO_EVERY_MS = 30 * 60 * 1000;
/** Wait after sign-in, so the first screens load first. */
export const AUTO_DELAY_MS = 6000;

type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem">;

/** On unless the person switched it off. A blocked storage counts as on. */
export function autoSpeedOn(store?: Reader): boolean {
  try {
    return (store ?? window.localStorage).getItem(AUTO_ON_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setAutoSpeed(on: boolean, store?: Writer) {
  try {
    (store ?? window.localStorage).setItem(AUTO_ON_KEY, on ? "on" : "off");
  } catch {
    /* no storage: the choice lasts until the window closes only */
  }
}

export function autoSpeedDue(lastAtMs: number, nowMs: number): boolean {
  return !(lastAtMs > 0) || nowMs - lastAtMs >= AUTO_EVERY_MS || nowMs < lastAtMs;
}

export function readAutoAt(store?: Reader): number {
  try {
    return Number((store ?? window.localStorage).getItem(AUTO_AT_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function writeAutoAt(ms: number, store?: Writer) {
  try {
    (store ?? window.localStorage).setItem(AUTO_AT_KEY, String(ms));
  } catch {
    /* ignore */
  }
}

export type SpeedNoticeText = { level: SpeedVerdict["level"]; title: string; body: string };

/** The message for a result, or null when the connection is fine (Excellent / Good) and nothing should be shown. */
export function speedNotice(result: SpeedResult): SpeedNoticeText | null {
  const v = speedVerdict(result);
  if (v.level === "great" || v.level === "good") return null;
  const where = result.path?.kind === "relay" ? ` · route: relay${result.path.relay ? ` ${result.path.relay}` : ""}` : "";
  if (v.cause === "offline") return { level: v.level, title: "No answer from the main PC", body: v.advice };
  const response = result.rttMs >= 1000 ? `${(result.rttMs / 1000).toFixed(1)} s` : `${result.rttMs} ms`;
  const title = v.level === "fair" ? "Your connection is a little slow" : "Your connection is slow";
  const cause = v.cause === "main-pc" ? "The main PC is busy." : "The network to the main PC is slow.";
  return { level: v.level, title, body: `${cause} Response ${response}${where}. Pages and saves may take longer. ${v.cause === "network" ? "Try another Wi-Fi or mobile data, or move closer to the router." : "Wait a moment, or ask who uses the main PC."}` };
}
