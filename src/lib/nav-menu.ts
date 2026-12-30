/** Side menu rules (Fix 133): the pinned row, the search and which group is open. Pure, no screen code. */

export type NavEntry = { name: string; href: string };

export const MAX_PINS = 6;
/** Shown until the user pins something of their own. */
export const DEFAULT_PINS = ["/invoices", "/receipts", "/customers", "/purchases"];

export function pinsKey(userId: string | null | undefined) {
  return `sjmr.nav-pins.${String(userId || "user")}`;
}

/** Saved pins, only the ones that still exist and are allowed (a removed or forbidden screen drops out), no repeats, at most MAX_PINS. */
export function normalizePins(saved: unknown, allowed: ReadonlySet<string>): string[] {
  const out: string[] = [];
  if (!Array.isArray(saved)) return out;
  for (const href of saved) {
    if (typeof href !== "string" || !allowed.has(href) || out.includes(href)) continue;
    out.push(href);
    if (out.length >= MAX_PINS) break;
  }
  return out;
}

/** Reads the user's pins: null = nothing saved yet (the default pins apply). */
export function readPins(storage: Pick<Storage, "getItem"> | null | undefined, key: string): string[] | null {
  try {
    const raw = storage?.getItem(key);
    if (raw == null) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : null;
  } catch {
    return null;
  }
}

export function writePins(storage: Pick<Storage, "setItem"> | null | undefined, key: string, pins: string[]) {
  try {
    storage?.setItem(key, JSON.stringify(pins.slice(0, MAX_PINS)));
  } catch {
    /* private window or blocked storage: the pins last until the window closes */
  }
}

/** Pin or unpin one screen. Pinning a seventh screen is refused (the list is returned unchanged). */
export function togglePin(pins: string[], href: string): { pins: string[]; refused: boolean } {
  if (pins.includes(href)) return { pins: pins.filter((x) => x !== href), refused: false };
  if (pins.length >= MAX_PINS) return { pins, refused: true };
  return { pins: [...pins, href], refused: false };
}

/** The pins to show: the saved ones, else the defaults, in both cases only screens the user may open. */
export function effectivePins(saved: string[] | null, allowed: ReadonlySet<string>): string[] {
  return normalizePins(saved ?? DEFAULT_PINS, allowed);
}

const taskWords: Record<string, string> = {
  "/receipts/new": "collect payment receive money customer receipt",
  "/vendor-payments": "pay supplier pay bill",
  "/invoices": "bill customer sales invoice",
  "/e-invoicing": "azdan provider submission readiness",
  "/settings": "provider setup document numbering preferences",
};

/** "email" finds "E-mail", "einvoicing" finds "E-invoicing" (Fix 877). */
export const plainWords = (text: string) => { const t = text.toLowerCase(); return `${t} ${t.replace(/[-\u2010-\u2015.'&/]/g, "")}`; };

/** Search over screen names and group names: every typed word must appear; names that start with the text come first. */
export function searchNav<T extends NavEntry & { group: string }>(items: T[], query: string): T[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const scored: { item: T; score: number; index: number }[] = [];
  items.forEach((item, index) => {
    const name = item.name.toLowerCase();
    const hay = plainWords(`${name} ${item.group} ${taskWords[item.href] || ""}`);
    if (!words.every((w) => hay.includes(w))) return;
    scored.push({ item, score: name.startsWith(words[0]!) ? 0 : name.includes(words[0]!) ? 1 : 2, index });
  });
  scored.sort((a, b) => a.score - b.score || a.index - b.index);
  return scored.map((x) => x.item);
}

/** The group that holds the screen being shown (the longest matching address wins, so /cash-assets/bank beats /cash-assets). */
export function groupOfPath<G extends { title: string; items: NavEntry[] }>(groups: G[], pathname: string): string | undefined {
  let best: { title: string; len: number } | undefined;
  for (const g of groups) {
    for (const item of g.items) {
      if (item.href === "/") continue;
      if (pathname === item.href || pathname.startsWith(`${item.href}/`)) {
        if (!best || item.href.length > best.len) best = { title: g.title, len: item.href.length };
      }
    }
  }
  return best?.title ?? (pathname === "/" ? groups.find((g) => g.items.some((i) => i.href === "/"))?.title : undefined);
}
