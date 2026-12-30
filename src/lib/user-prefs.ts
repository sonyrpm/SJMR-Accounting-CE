/**
 * Fix 689: personal preferences. The switches of Settings > Display (new window, scroll bars, save confirmation delay) are
 * personal choices; each user may keep their own. A user with no saved value inherits the company value, so nothing changes for
 * existing users. Company-wide settings stay in the settings row.
 */
export const PERSONAL_KEYS = {
  ui_new_window_browser: "bool",
  ui_new_window_electron: "bool",
  ui_scroll_browser: "bool",
  ui_scroll_electron: "bool",
  ui_hscroll_browser: "bool",
  ui_hscroll_electron: "bool",
  ui_save_delay_sec: "int",
} as const;
export type PersonalKey = keyof typeof PERSONAL_KEYS;
export type UserPrefs = Partial<Record<PersonalKey, boolean | number>>;

export const PERSONAL_LABELS: Record<PersonalKey, string> = {
  ui_new_window_browser: "Open in new window (browser)",
  ui_new_window_electron: "Open in new window (desktop app)",
  ui_scroll_browser: "Vertical scroll bar (browser)",
  ui_scroll_electron: "Vertical scroll bar (desktop app)",
  ui_hscroll_browser: "Horizontal scroll bar (browser)",
  ui_hscroll_electron: "Horizontal scroll bar (desktop app)",
  ui_save_delay_sec: "Save confirmation delay (seconds)",
};

/** Fix 928: the lines of Settings > Display, with the key of the SJMR program window and the key of a browser (or phone). */
export const PREF_ROWS = [
  { title: "Open documents in a new window", hint: "Document numbers, New and the lines of a report open beside the list.", program: "ui_new_window_electron", browser: "ui_new_window_browser" },
  { title: "Scroll bar", hint: "For a small window that cuts off fields.", program: "ui_scroll_electron", browser: "ui_scroll_browser" },
  { title: "Sideways scroll bar", hint: "Only wide tables scroll sideways; the buttons stay.", program: "ui_hscroll_electron", browser: "ui_hscroll_browser" },
] as const satisfies readonly { title: string; hint: string; program: PersonalKey; browser: PersonalKey }[];

export function isPersonalKey(key: string): key is PersonalKey {
  return Object.prototype.hasOwnProperty.call(PERSONAL_KEYS, key);
}

function cleanValue(key: PersonalKey, value: unknown): boolean | number | undefined {
  if (PERSONAL_KEYS[key] === "bool") return typeof value === "boolean" ? value : undefined;
  const n = typeof value === "number" || (typeof value === "string" && value.trim() !== "") ? Math.round(Number(value)) : NaN;
  return Number.isFinite(n) ? Math.min(60, Math.max(1, n)) : undefined;
}

/** Only known keys with a valid value; anything else is dropped. */
export function cleanUserPrefs(input: unknown): UserPrefs {
  const out: UserPrefs = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!isPersonalKey(key)) continue;
    const v = cleanValue(key, value);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

export function parseUserPrefs(text: unknown): UserPrefs {
  if (typeof text !== "string" || !text.trim()) return {};
  try {
    return cleanUserPrefs(JSON.parse(text));
  } catch {
    return {};
  }
}

/** A change from Settings > Display > My choice: a value sets it, null removes it (back to the company value). Unknown keys are refused. */
export function applyPrefsPatch(current: UserPrefs, patch: unknown): UserPrefs {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Invalid preferences.");
  const next: UserPrefs = { ...cleanUserPrefs(current) };
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (!isPersonalKey(key)) throw new Error("This is not a personal preference.");
    if (value === null) {
      delete next[key];
      continue;
    }
    const v = cleanValue(key, value);
    if (v === undefined) throw new Error(`Invalid value for ${PERSONAL_LABELS[key]}.`);
    next[key] = v;
  }
  return next;
}

/** The company settings with this user's own choices on top (what the screens should use for this user). */
export function mergeUserPrefs<T extends Record<string, unknown>>(settings: T, prefs: UserPrefs | null | undefined): T {
  if (!prefs) return settings;
  const own = cleanUserPrefs(prefs);
  return Object.keys(own).length ? { ...settings, ...own } : settings;
}
