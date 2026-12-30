/**
 * Fix 302: the network speed test of this window (Settings > UI Settings > Network speed test).
 * Pure rating rules + a runner that talks to the main PC's /__desktop/speed-* routes. Nothing here changes any books data.
 */
export type SpeedLevel = "great" | "good" | "fair" | "slow" | "bad";

export type SpeedResult = {
  at: string;
  /** Median round trip of the small requests, ms (what the window waits for, network + main PC). */
  rttMs: number;
  /** Time the main PC itself spent on a trivial books read, ms (null = not measured). */
  dbMs: number | null;
  /** Spread of the round trips, ms. */
  jitterMs: number;
  /** Requests that got no answer, out of `pings`. */
  lost: number;
  pings: number;
  downMbps: number | null;
  upMbps: number | null;
  /** How this device reaches the main PC (Fix 303): from the VPN helper. Missing in results saved before. */
  path?: { kind: PathKind; relay?: string };
};

export type PathKind = "local" | "lan" | "direct" | "relay" | "idle" | "offline" | "unknown";

/** Words for the Route tile: [value, hint, good?]. good = true green, false amber, null neutral. */
export function pathWords(path?: { kind: PathKind; relay?: string }): { value: string; hint: string; good: boolean | null } {
  switch (path?.kind) {
    case "local": return { value: "This PC", hint: "the main PC itself", good: true };
    case "lan": return { value: "Local network", hint: "same office network", good: true };
    case "direct": return { value: "Direct", hint: "straight to the main PC", good: true };
    case "relay": return { value: "Relay", hint: path.relay ? `through relay ${path.relay}` : "through a relay server", good: false };
    case "idle": return { value: "Idle", hint: "no traffic seen yet", good: null };
    case "offline": return { value: "Offline", hint: "VPN device not connected", good: false };
    default: return { value: "–", hint: "not known", good: null };
  }
}

/**
 * Yardstick (Fix 304): the app works well over the VPN at about 512 kbit/s, so 2 Mbit/s counts as the best case.
 * Tailscale publishes no speed limit for its free plan; this is SJMR's own reference, the same for a direct path and a relay.
 */
export const VPN_BEST_MBPS = { direct: 2, relay: 2 } as const;

/** How close the measured speed is to the best case of the route in use: percent (0-100) and the reference used. */
export function benchmarkOf(r: Pick<SpeedResult, "downMbps" | "upMbps" | "path">): { pct: number; refMbps: number; route: "direct" | "relay" } | null {
  const speeds = [r.downMbps, r.upMbps].filter((v): v is number => v != null && v > 0);
  if (!speeds.length) return null;
  const route = r.path?.kind === "relay" ? "relay" : "direct";
  const refMbps = VPN_BEST_MBPS[route];
  return { pct: Math.round(clamp((Math.min(...speeds) / refMbps) * 100, 0, 100)), refMbps, route };
}

export type SpeedVerdict = {
  level: SpeedLevel;
  /** 0 (worst) to 100 (best): the needle of the gauge. */
  score: number;
  title: string;
  advice: string;
  /** What is slow: nothing / the network between this window and the main PC / the main PC itself / no answer. */
  cause: "none" | "network" | "main-pc" | "offline";
};

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Score of the response time: 0 ms = 100, 150 ms = 80, 400 ms = 55, 1,000 ms = 25, 2,500 ms and more = 0. */
export function rttScore(ms: number): number {
  const points: [number, number][] = [[0, 100], [150, 80], [400, 55], [1000, 25], [2500, 0]];
  if (ms <= 0) return 100;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    if (ms <= x1) return y0 + ((y1 - y0) * (ms - x0)) / (x1 - x0);
  }
  return 0;
}

/** Score of a transfer speed in Mbit/s: 0.05 = 0, 0.15 = 25, 0.5 = 65, 1 = 85, 2 and more = 100 (Owner: 512 kbit/s over the VPN is fine for the app, so 2 Mbit/s is the top). */
export function speedScore(mbps: number): number {
  const points: [number, number][] = [[0.05, 0], [0.15, 25], [0.5, 65], [1, 85], [2, 100]];
  if (mbps <= points[0][0]) return 0;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    if (mbps <= x1) return y0 + ((y1 - y0) * (mbps - x0)) / (x1 - x0);
  }
  return 100;
}

export function levelOf(score: number): SpeedLevel {
  if (score >= 85) return "great";
  if (score >= 65) return "good";
  if (score >= 40) return "fair";
  if (score >= 15) return "slow";
  return "bad";
}

export function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function jitter(values: number[]): number {
  if (values.length < 2) return 0;
  let sum = 0;
  for (let i = 1; i < values.length; i++) sum += Math.abs(values[i] - values[i - 1]);
  return sum / (values.length - 1);
}

/** Mbit/s from bytes and milliseconds. */
export function mbps(bytes: number, ms: number): number {
  if (!(ms > 0) || !(bytes > 0)) return 0;
  return (bytes * 8) / 1_000_000 / (ms / 1000);
}

/** The verdict shown on the gauge. The weakest part decides (a fast download does not help a slow response). */
export function speedVerdict(r: SpeedResult): SpeedVerdict {
  if (r.pings > 0 && r.lost >= r.pings) {
    return { level: "bad", score: 0, title: "No answer", cause: "offline", advice: "The main PC did not answer. Check Wi-Fi or mobile data, the VPN and that the main PC is on." };
  }
  const parts = [rttScore(r.rttMs)];
  if (r.downMbps != null) parts.push(speedScore(r.downMbps));
  if (r.upMbps != null) parts.push(speedScore(r.upMbps));
  let score = Math.min(...parts);
  const lossPct = r.pings ? (r.lost / r.pings) * 100 : 0;
  if (lossPct > 0) score -= Math.min(30, lossPct * 1.5);
  if (r.jitterMs > 300) score -= 10;
  score = Math.round(clamp(score, 0, 100));
  const level = levelOf(score);
  const mainPcSlow = r.dbMs != null && r.dbMs > 800;
  let cause: SpeedVerdict["cause"] = "none";
  if (level === "fair" || level === "slow" || level === "bad") cause = mainPcSlow ? "main-pc" : "network";
  const titles: Record<SpeedLevel, string> = { great: "Excellent", good: "Good", fair: "Fair", slow: "Slow", bad: "Very slow" };
  let advice = "The connection is fine for daily work.";
  if (cause === "main-pc") advice = "The network is fine, but the main PC is slow to read its books. Wait for backups or other jobs on it to end, or check that the PC is not overloaded.";
  else if (cause === "network") {
    advice = lossPct >= 20 ? "Many requests got no answer. The signal is weak or the VPN is unstable. Move closer to the router or change the network." : "The network between this device and the main PC is slow. Try Wi-Fi instead of mobile data (or the other way), move closer to the router, and wait before saving large documents.";
    if (r.path?.kind === "relay") advice += " This device reaches the main PC through a relay server, which is slower than a direct connection. A different Wi-Fi (or mobile data) often gives a direct path.";
  } else if (level === "good") advice = "Good for daily work. Large reports may take a moment.";
  return { level, score, title: titles[level], advice, cause };
}

export const LEVEL_COLOR: Record<SpeedLevel, string> = { great: "#16a34a", good: "#65a30d", fair: "#d97706", slow: "#ea580c", bad: "#dc2626" };

/** Last results kept in this window's browser storage (never sent anywhere). */
const HISTORY_KEY = "sjmr.speed-history";
export function readSpeedHistory(store?: Pick<Storage, "getItem">): SpeedResult[] {
  try {
    const raw = (store ?? window.localStorage).getItem(HISTORY_KEY);
    const list = raw ? (JSON.parse(raw) as SpeedResult[]) : [];
    return Array.isArray(list) ? list.slice(0, 8) : [];
  } catch {
    return [];
  }
}
export function writeSpeedHistory(list: SpeedResult[], store?: Pick<Storage, "setItem">) {
  try {
    (store ?? window.localStorage).setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 8)));
  } catch {
    /* no storage: the history is only a convenience */
  }
}

export type SpeedStep = "response" | "download" | "upload";
export type SpeedProgress = (step: SpeedStep, done: number, total: number) => void;
type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export const PINGS = 8;
const PING_TIMEOUT_MS = 6000;
const TRANSFER_TIMEOUT_MS = 20_000;

async function timed(fetcher: Fetcher, url: string, init: RequestInit, timeoutMs: number): Promise<{ ms: number; res: Response }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const res = await fetcher(url, { ...init, signal: ctl.signal, cache: "no-store" });
    return { ms: performance.now() - t0, res };
  } finally {
    clearTimeout(timer);
  }
}

/** Runs the whole test: 8 small requests, one download (128 KB, then 1 MB when the line is fast), one upload (256 KB). */
export const QUICK_PINGS = 5;

/** `quick` = only the small requests (about 5 seconds): the check that runs by itself after sign-in. */
export async function runSpeedTest(fetcher: Fetcher, headers: Record<string, string>, onProgress?: SpeedProgress, now: () => string = () => new Date().toISOString(), opts: { quick?: boolean } = {}): Promise<SpeedResult> {
  const pingCount = opts.quick ? QUICK_PINGS : PINGS;
  let route: SpeedResult["path"];
  const rtts: number[] = [];
  let lost = 0;
  let dbMs: number | null = null;
  for (let i = 0; i < pingCount; i++) {
    onProgress?.("response", i, pingCount);
    try {
      const { ms, res } = await timed(fetcher, `/__desktop/speed-ping?db=${i === 0 ? 1 : 0}&n=${Date.now()}${i}`, { headers }, PING_TIMEOUT_MS);
      if (!res.ok) throw new Error("bad answer");
      const body = (await res.json().catch(() => ({}))) as { dbMs?: number | null; path?: { kind?: PathKind; relay?: string } };
      if (i === 0 && typeof body.dbMs === "number") dbMs = body.dbMs;
      // the route of the LAST ping that knows it: the first ping can arrive before the helper has seen any traffic from this device
      if (body.path?.kind && (body.path.kind !== "idle" || !route)) route = { kind: body.path.kind, ...(body.path.relay ? { relay: body.path.relay } : {}) };
      if (i > 0) rtts.push(ms); // the first request also opens the connection and times the books: it is not counted
    } catch {
      lost += 1;
    }
  }
  onProgress?.("response", pingCount, pingCount);
  const result: SpeedResult = { at: now(), rttMs: Math.round(median(rtts)), dbMs, jitterMs: Math.round(jitter(rtts)), lost, pings: pingCount, downMbps: null, upMbps: null, ...(route ? { path: route } : {}) };
  if (lost >= pingCount || opts.quick) return result;
  try {
    onProgress?.("download", 0, 1);
    const download = async (kb: number) => {
      const t0 = performance.now();
      const r = await timed(fetcher, `/__desktop/speed-down?kb=${kb}&n=${Date.now()}`, { headers }, TRANSFER_TIMEOUT_MS);
      const bytes = (await r.res.arrayBuffer()).byteLength;
      return { bytes, ms: performance.now() - t0 };
    };
    let t = await download(128);
    if (t.ms < 1500) t = await download(1024); // a fast line gets a bigger sample, a slow one is not kept waiting
    result.downMbps = Math.round(mbps(t.bytes, t.ms) * 100) / 100;
    onProgress?.("download", 1, 1);
  } catch {
    result.downMbps = null;
  }
  try {
    onProgress?.("upload", 0, 1);
    const payload = new Uint8Array(256 * 1024);
    for (let i = 0; i < payload.length; i += 1024) payload[i] = i & 255;
    const t0 = performance.now();
    const r = await timed(fetcher, `/__desktop/speed-up?n=${Date.now()}`, { method: "POST", headers: { ...headers, "content-type": "application/octet-stream" }, body: payload }, TRANSFER_TIMEOUT_MS);
    await r.res.text();
    result.upMbps = Math.round(mbps(payload.length, performance.now() - t0) * 100) / 100;
    onProgress?.("upload", 1, 1);
  } catch {
    result.upMbps = null;
  }
  return result;
}
