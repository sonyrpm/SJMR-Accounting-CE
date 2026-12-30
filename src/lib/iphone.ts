/**
 * Fix 885: SJMR on an iPhone or iPad, in Safari or from its own icon on the Home Screen. No imports here: this file is read by many screens.
 * An iPhone page cannot put a file into Downloads by itself, and its print window ignores the page size of the document. So every file SJMR makes is
 * offered in a small window with the iPhone's own Share: Save to Files, WhatsApp, Mail and Print (components/iphone-file-sheet.tsx draws it).
 */
type Nav = { userAgent?: string; maxTouchPoints?: number; standalone?: boolean; canShare?: (d: { files: File[] }) => boolean; share?: (d: { files: File[] }) => Promise<void>; wakeLock?: { request: (kind: "screen") => Promise<{ release: () => Promise<void> }> } };
const nav = (): Nav => (typeof navigator === "undefined" ? {} : (navigator as unknown as Nav));

/** An iPad calls itself a Mac; a Mac has no touch screen. */
export function isIphone(): boolean {
  if (typeof window === "undefined") return false;
  const agent = String(nav().userAgent || "");
  return /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && Number(nav().maxTouchPoints || 0) > 1);
}
/** Opened from its icon, without the bars of Safari. */
export const onHomeScreen = (): boolean => nav().standalone === true || (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches);
/** A print button makes the PDF first: in the Android app, and on an iPhone. */
export function printsAsPdf(): boolean {
  if (typeof window === "undefined") return false;
  return typeof (window as unknown as { SjmrAndroid?: { printPdf?: unknown } }).SjmrAndroid?.printPdf === "function" || isIphone();
}

export type ReadyFile = { id: number; name: string; file: File | null; print: boolean; /** still coming from the main PC */ got: number; total: number; error: string };
let shown: ReadyFile | null = null, last = 0, stopGetting: AbortController | null = null;
const listeners = new Set<() => void>();
const put = (next: ReadyFile | null) => { shown = next; for (const fn of [...listeners]) fn(); };
export const getReadyFile = (): ReadyFile | null => shown;
export function subscribeReadyFile(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }
export function closeReadyFile() { stopGetting?.abort(); stopGetting = null; put(null); }

const TYPES: Record<string, string> = {
  pdf: "application/pdf", csv: "text/csv", txt: "text/plain", json: "application/json", xml: "application/xml", zip: "application/zip", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
const cleanName = (name: string) => String(name || "").replace(/[\\/:*?"<>|]+/g, "-").trim() || "SJMR file";
const asFile = (blob: Blob, name: string) => {
  const own = blob.type.split(";")[0], type = own && own !== "application/octet-stream" ? own : TYPES[name.split(".").at(-1)!.toLowerCase()] || "application/octet-stream";
  return new File([blob], name, { type });
};
export function offerFile(blob: Blob, name: string, how: { print?: boolean } = {}) {
  stopGetting?.abort(); stopGetting = null;
  const clean = cleanName(name);
  put({ id: ++last, name: clean, file: asFile(blob, clean), print: how.print === true, got: blob.size, total: blob.size, error: "" });
}

/** Larger files would fill the memory of the page; Safari gets them itself. */
export const MOST_BYTES = 200 * 1024 * 1024;
async function getAndOffer(url: string, name: string, straight: () => void) {
  stopGetting?.abort();
  const mine = (stopGetting = new AbortController()), id = ++last, clean = cleanName(name);
  const say = (more: Partial<ReadyFile>) => { if (shown?.id === id) put({ ...shown, ...more }); };
  put({ id, name: clean, file: null, print: false, got: 0, total: 0, error: "" });
  try {
    const answer = await fetch(url, { signal: mine.signal, credentials: "same-origin" });
    if (!answer.ok || !answer.body) throw new Error("This download has ended. Start it again.");
    const total = Number(answer.headers.get("content-length") || 0), parts: Uint8Array<ArrayBuffer>[] = [], reader = answer.body.getReader();
    let got = 0, drawn = 0;
    for (;;) {
      const { done, value } = total > MOST_BYTES ? { done: false, value: undefined } : await reader.read();
      if (done) break;
      got += value?.length || 0;
      if (!value || got > MOST_BYTES) { mine.abort(); if (shown?.id === id) put(null); straight(); return; }
      parts.push(value as Uint8Array<ArrayBuffer>);
      if (Date.now() - drawn > 200) { drawn = Date.now(); say({ got, total }); }
    }
    if (total && got < total) throw new Error("The connection was lost. Start it again.");
    say({ file: asFile(new Blob(parts, { type: answer.headers.get("content-type") || "" }), clean), got, total: got });
  } catch (e) {
    if (!mine.signal.aborted) say({ error: e instanceof Error && /ended|lost/.test(e.message) ? e.message : "The connection was lost. Start it again." });
  } finally { if (stopGetting === mine) stopGetting = null; }
}

export const canShareFile = (file: File): boolean => { try { return typeof nav().share === "function" && nav().canShare?.({ files: [file] }) === true; } catch { return false; } };
/** "done", "closed" (the person closed the iPhone's window) or "again" (Safari wants a new tap). Must run straight in a tap. */
export async function shareFile(file: File): Promise<"done" | "closed" | "again"> {
  try { await nav().share!({ files: [file] }); return "done"; } catch (e) { return e instanceof Error && e.name === "AbortError" ? "closed" : "again"; }
}

/** Marks the one link that must really download (the way out when there is no Share: a plain http address). */
export const STRAIGHT = "data-straight";
let installed = false;
/** Once per page, only on an iPhone: every "save this file" of SJMR comes to offerFile, whichever screen made it. */
export function installIphone() {
  if (installed || !isIphone()) return;
  installed = true;
  const blobs = new Map<string, Blob>(), make = URL.createObjectURL.bind(URL), drop = URL.revokeObjectURL.bind(URL), click = HTMLAnchorElement.prototype.click;
  URL.createObjectURL = (what: Blob | MediaSource) => { const url = make(what); if (what instanceof Blob) blobs.set(url, what); return url; };
  URL.revokeObjectURL = (url: string) => { blobs.delete(url); drop(url); };
  const take = (a: HTMLAnchorElement): boolean => {
    if (!a.hasAttribute("download") || a.hasAttribute(STRAIGHT)) return false;
    const name = a.getAttribute("download") || "", blob = blobs.get(a.href);
    if (blob) { offerFile(blob, name); return true; }
    const url = new URL(a.href, location.href);
    if (url.protocol !== "data:" && (url.origin !== location.origin || !url.pathname.startsWith("/__desktop/"))) return false;
    void getAndOffer(a.href, name || url.pathname.split("/").at(-1)!, () => click.call(a));
    return true;
  };
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) { if (!take(this)) click.call(this); };
  document.addEventListener("click", (e) => { const a = (e.target as Element | null)?.closest?.("a"); if (a && take(a)) e.preventDefault(); }, true);
}

let awake: Promise<{ release: () => Promise<void> } | null> | null = null, wanted = false;
/** The screen stays on while files are sent (iOS 16.4; from the icon iOS 18.4). An older iPhone does nothing. */
export function keepScreenOn(on: boolean) {
  if (!isIphone()) return;
  const ask = () => { awake = nav().wakeLock?.request("screen").catch(() => null) || null; };
  if (on && !wanted) { ask(); document.addEventListener("visibilitychange", again); }
  if (!on && wanted) { document.removeEventListener("visibilitychange", again); void awake?.then((lock) => lock?.release()).catch(() => undefined); awake = null; }
  wanted = on;
  function again() { if (wanted && document.visibilityState === "visible") ask(); }
}

export const ANDROID_APP = "https://sjmrsoft.com/downloads/SjmrAccounting.apk";
export type PhoneKind = "android" | "iphone";
/** The phone SJMR is open on, when that is a normal browser: "" on a computer, in the Android app and from the Home Screen icon. */
export function phoneInBrowser(): PhoneKind | "" {
  const agent = String(nav().userAgent || "");
  if (typeof window === "undefined" || /SJMRAndroid\//.test(agent) || onHomeScreen()) return "";
  return isIphone() ? "iphone" : /Android/.test(agent) ? "android" : "";
}
const HINT = "sjmr.phone-hint";
export const hintClosed = (): boolean => { try { return localStorage.getItem(HINT) === "1"; } catch { return true; } };
export const closeHint = () => { try { localStorage.setItem(HINT, "1"); } catch { /* it shows again */ } };
