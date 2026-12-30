import { useEffect, useState } from "react";

let cachedZone = "";
let loadingZone: Promise<string> | null = null;

export function formatPcTime(iso: string | null | undefined, timeZone: string): string {
  const raw = String(iso || "").trim();
  if (!raw) return "—";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "—";
  let zone = String(timeZone || "").trim();
  try {
    Intl.DateTimeFormat("en-GB", { timeZone: zone }).format(date);
  } catch {
    zone = "UTC";
  }
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value || "";
  const hour = pick("hour") === "24" ? "00" : pick("hour");
  return `${pick("year")}-${pick("month")}-${pick("day")} ${hour}:${pick("minute")}:${pick("second")}`;
}

/** Clock time only, e.g. "11:08 AM", in the main PC time zone. Empty when unknown. */
export function formatPcClock(iso: string | null | undefined, timeZone: string): string {
  const raw = String(iso || "").trim();
  if (!raw) return "";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "";
  let zone = String(timeZone || "").trim();
  try {
    Intl.DateTimeFormat("en-US", { timeZone: zone }).format(date);
  } catch {
    zone = "UTC";
  }
  return new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit", hour12: true }).format(date);
}

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Dubai";
  } catch {
    return "Asia/Dubai";
  }
}

export function loadPcTimeZone(): Promise<string> {
  if (cachedZone) return Promise.resolve(cachedZone);
  if (!loadingZone) {
    loadingZone = fetch("/__desktop/time-zone", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { timeZone?: string } | null) => {
        cachedZone = String(body?.timeZone || "").trim() || browserTimeZone();
        return cachedZone;
      })
      .catch(() => {
        cachedZone = browserTimeZone();
        return cachedZone;
      });
  }
  return loadingZone;
}

export function usePcTimeZone(): string {
  const [zone, setZone] = useState(cachedZone || browserTimeZone());
  useEffect(() => {
    let live = true;
    void loadPcTimeZone().then((next) => {
      if (live) setZone(next);
    });
    return () => {
      live = false;
    };
  }, []);
  return zone;
}
