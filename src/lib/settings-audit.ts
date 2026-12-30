/**
 * Fix 678: one audit row for every Settings save that changes something: who, when (the audit row time), which keys,
 * the old and the new value. Secret-like keys are never written in clear, long values (design JSON, images) are shortened.
 */
import { sameSettingValue } from "./settings-save";

/** Key names that may hold a password, PIN, token or key: logged only as "(changed)". */
export const SECRET_SETTING_KEY = /(pass(word)?|pin(_|$)|_pin|secret|token|api_?key|private|credential|hash|salt|otp)/i;
/** Values shown only by their last four characters. */
export const PARTIAL_SETTING_KEYS = new Set(["einvoice_iban"]);
const LONG_VALUE = 200;

export function maskSettingValue(key: string, value: unknown): unknown {
  if (value == null || value === "") return value ?? null;
  if (SECRET_SETTING_KEY.test(key)) return "(hidden)";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  if (PARTIAL_SETTING_KEYS.has(key)) return text.length > 4 ? `${"•".repeat(Math.min(8, text.length - 4))}${text.slice(-4)}` : "••••";
  if (/^data:/i.test(text)) return `(image, ${text.length} characters)`;
  if (text.length > LONG_VALUE) return `${text.slice(0, 80)}… (${text.length} characters)`;
  return typeof value === "boolean" || typeof value === "number" ? value : text;
}

export type SettingsChange = { keys: string[]; oldData: Record<string, unknown>; newData: Record<string, unknown>; notes: string };

/** Compares the settings row before and after a save, for the keys that were written. Returns null when nothing changed. */
export function settingsChange(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  keys: Iterable<string>,
): SettingsChange | null {
  const changed: string[] = [];
  const oldData: Record<string, unknown> = {};
  const newData: Record<string, unknown> = {};
  for (const key of new Set(keys)) {
    if (key === "updated_at") continue;
    const a = before ? before[key] : undefined;
    const b = after ? after[key] : undefined;
    if (sameSettingValue(a, b)) continue;
    changed.push(key);
    oldData[key] = maskSettingValue(key, a);
    newData[key] = maskSettingValue(key, b);
  }
  if (!changed.length) return null;
  changed.sort();
  const shown = changed.slice(0, 12).join(", ");
  return { keys: changed, oldData, newData, notes: `Settings changed: ${shown}${changed.length > 12 ? ` and ${changed.length - 12} more` : ""}` };
}

/** Column names from "column = $n" pieces of the settings update. */
export function settingsColumnsFromSets(sets: readonly string[]): string[] {
  const cols: string[] = [];
  for (const piece of sets) {
    const m = /^\s*([a-z_][a-z0-9_]*)\s*=/.exec(piece);
    if (m && m[1] !== "updated_at") cols.push(m[1]);
  }
  return cols;
}
