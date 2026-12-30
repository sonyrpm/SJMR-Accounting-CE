/** Pure opening decision. Child layout follows the URL, not a copied session flag. */

export function stripChildQuery(path: string): string {
  const raw = String(path || "");
  const qAt = raw.indexOf("?");
  if (qAt < 0) return raw;
  const params = new URLSearchParams(raw.slice(qAt + 1));
  params.delete("child");
  const next = params.toString();
  return next ? `${raw.slice(0, qAt)}?${next}` : raw.slice(0, qAt);
}

export function withChildQuery(path: string): string {
  const bare = stripChildQuery(path);
  return bare.includes("?") ? `${bare}&child=1` : `${bare}?child=1`;
}

export function searchHasChild(search: string): boolean {
  const params = new URLSearchParams(String(search || "").replace(/^\?/, ""));
  const value = (params.get("child") || "").replace(/^"|"$/g, "");
  return value === "1";
}

export type OpenAction = "wait" | "window" | "navigate";

export function decideDocumentOpen(input: {
  ready: boolean;
  separate: boolean;
  inChild: boolean;
  path: string;
}): { action: OpenAction; href: string } {
  if (!input.ready) return { action: "wait", href: input.path };
  if (input.separate) return { action: "window", href: withChildQuery(input.path) };
  if (input.inChild) return { action: "navigate", href: withChildQuery(input.path) };
  return { action: "navigate", href: stripChildQuery(input.path) };
}

/**
 * Fix 799: the desktop program opens a window only when its key starts with "sjmr" (safeWindowKey in desktop/electron-main.cjs) and
 * answers "This transaction is not available" for any other key. Every window opened through openAppPath gets a valid key here.
 */
export function appWindowKey(key: string): string {
  const k = String(key ?? "");
  return k.startsWith("sjmr") ? k : `sjmr_${k}`;
}
