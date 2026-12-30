import { phoneTerm, searchTerms, termInText } from "./list-search.ts";

/** Screen points. 1 pt = 4/3 CSS px at 96 px per inch. Not a print point. */
export const PT_TO_PX = 4 / 3;

export type ColLayout = {
  key: string;
  label: string;
  pt?: number;
  minPt?: number;
  maxPt?: number;
  flex?: boolean;
  lock?: boolean;
  hidden?: boolean;
  /** Fix 859: the default width before it was made smaller. A saved width equal to it was never chosen by the user. */
  oldPt?: number;
  /** Previous combined-column key. Its saved width seeds this column once; a hide is not copied. */
  migrateFrom?: string;
};

export type ColPref = { key: string; visible: boolean; pt: number };

export function ptToPx(pt: number) {
  return Math.round(pt * PT_TO_PX);
}

export function isActionColumn(key: string) {
  return key === "actions" || key === "act";
}

/** Fix 859: the three-dot column is only as wide as its button (and grows when the row has more buttons). */
export const ACTION_PT = 42;
/** The widths the Actions column had by default before. */
const OLD_ACTION_PTS = [120, 140];

export function clampPt(col: ColLayout, pt: number) {
  if (isActionColumn(col.key)) {
    const n = Number(pt);
    if (!Number.isFinite(n)) return ACTION_PT;
    return Math.min(320, Math.max(ACTION_PT, Math.round(n)));
  }
  const min = col.minPt ?? (col.flex ? 120 : 72);
  const max = col.maxPt ?? (col.flex ? 480 : 240);
  const fallback = col.pt ?? (col.flex ? 220 : 100);
  const n = Number(pt);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** The width a column starts with. */
export function defaultPt(col: ColLayout) {
  return clampPt(col, isActionColumn(col.key) ? ACTION_PT : (col.pt ?? (col.flex ? 220 : 100)));
}

/**
 * The least width of the column that takes the leftover space: its minimum, or the width the user typed. (Before Fix 859 its default
 * width was the least width, so the invoice list was wider than a 1366 px screen and the menu column was off the right edge.)
 */
export function flexMinPt(col: ColLayout, pt?: number) {
  return pt !== undefined && pt !== defaultPt(col) ? pt : (col.minPt ?? 140);
}

export function defaultPrefs(columns: ColLayout[]): ColPref[] {
  return columns.map((col) => ({
    key: col.key,
    visible: col.lock ? true : !col.hidden,
    pt: defaultPt(col),
  }));
}

/** `manual`: the user dragged the widths, so every saved width is his own. */
export function mergePrefs(columns: ColLayout[], saved: unknown, manual = false): ColPref[] {
  const defaults = defaultPrefs(columns);
  if (!Array.isArray(saved)) return defaults;
  const byKey = new Map<string, { visible?: boolean; pt?: number }>();
  for (const row of saved) {
    if (!row || typeof row !== "object") continue;
    const key = String((row as { key?: string }).key || "");
    if (!key) continue;
    byKey.set(key, row as { visible?: boolean; pt?: number });
  }
  return defaults.map((pref) => {
    const col = columns.find((item) => item.key === pref.key)!;
    const prior = byKey.get(pref.key);
    if (prior) {
      const unchosen = !manual && (isActionColumn(col.key) ? OLD_ACTION_PTS.includes(Number(prior.pt)) : col.oldPt !== undefined && Number(prior.pt) === col.oldPt);
      return {
        key: pref.key,
        visible: col.lock ? true : prior.visible !== false,
        pt: unchosen ? pref.pt : clampPt(col, prior.pt ?? pref.pt),
      };
    }
    const migrated = col.migrateFrom ? byKey.get(col.migrateFrom) : undefined;
    if (!migrated) return pref;
    return {
      key: pref.key,
      visible: col.lock ? true : pref.visible,
      pt: clampPt(col, migrated.pt ?? pref.pt),
    };
  });
}

export function visibleKeys(columns: ColLayout[], prefs: ColPref[]) {
  const allow = new Set(prefs.filter((pref) => pref.visible).map((pref) => pref.key));
  const keys = columns.filter((col) => col.lock || allow.has(col.key)).map((col) => col.key);
  return keys.length ? keys : columns.filter((col) => col.lock).map((col) => col.key);
}

export function rowMatchesQuery(blob: string, query: string) {
  const terms = searchTerms(query);
  if (!terms.length) return true;
  const hay = String(blob || "").toLowerCase().replace(/\s+/g, " ");
  if (terms.every((term) => termInText(term, hay))) return true;
  return terms.length > 1 && Boolean(phoneTerm(query)) && termInText(query, hay); // Fix 941: a phone number typed with spaces
}

/** Terms found on the row but not in the columns the user can see. */
export function hiddenMatchTerms(query: string, fullText: string, visibleText: string) {
  const full = String(fullText || "").toLowerCase();
  const visible = String(visibleText || "").toLowerCase();
  return searchTerms(query)
    .map((term) => term.toLowerCase())
    .filter((term) => full.includes(term) && !visible.includes(term));
}
