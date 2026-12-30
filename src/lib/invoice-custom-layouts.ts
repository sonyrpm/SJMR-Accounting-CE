/**
 * Fix 61 — added layouts ("custom layouts").
 * A custom layout is a named copy of one built-in layout's structure, with its own saved design values
 * (fonts, columns, colours, fields, signature positions) and its own custom style (invoice-css.ts).
 * It is chosen in Invoice design like any layout. Printing never needs to know about it: choosing a custom
 * layout loads its values into the normal settings columns and sets invoice_design to its base layout.
 * Only the Invoice design page remembers which custom layout is selected (invoice_custom_active).
 */
import { INVOICE_LAYOUTS, REPLACED_LAYOUTS, asLayout, type InvoiceLayout } from "@/lib/invoice-theme";
import { cleanProfile, freshLayoutProfile, type LayoutProfile, type LayoutProfiles } from "@/lib/invoice-layout-profiles";

export type CustomLayout = { id: string; name: string; base: InvoiceLayout; profile: LayoutProfile };

export const CUSTOM_LAYOUTS_MAX = 12;
export const CUSTOM_LAYOUTS_TEXT_MAX = 400_000;
const NAME_MAX = 40;

export function cleanLayoutName(raw: unknown): string {
  return String(raw ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F<>"\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NAME_MAX);
}

export function parseCustomLayouts(raw: unknown): CustomLayout[] {
  let arr: unknown = raw;
  if (typeof raw === "string") {
    try {
      arr = raw.trim() ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];
  const out: CustomLayout[] = [];
  const seen = new Set<string>();
  for (const item of arr) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const id = String(row.id || "");
    const name = cleanLayoutName(row.name);
    if (!/^c[0-9]{1,6}$/.test(id) || seen.has(id) || !name) continue;
    if (!INVOICE_LAYOUTS.some((l) => l.id === row.base) && !REPLACED_LAYOUTS[String(row.base)]) continue;
    seen.add(id);
    out.push({ id, name, base: asLayout(row.base), profile: cleanProfile(row.profile) });
    if (out.length >= CUSTOM_LAYOUTS_MAX) break;
  }
  return out;
}

export function stringifyCustomLayouts(list: CustomLayout[]): string {
  const text = JSON.stringify(list.slice(0, CUSTOM_LAYOUTS_MAX));
  return text.length > CUSTOM_LAYOUTS_TEXT_MAX ? "[]" : text;
}

/** A name that does not repeat a built-in layout name or another custom layout name. */
export function uniqueLayoutName(name: string, customs: CustomLayout[]): string {
  const base = cleanLayoutName(name) || "New layout";
  const taken = new Set([...INVOICE_LAYOUTS.map((l) => l.label), ...customs.map((c) => c.name)].map((n) => n.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n < 100; n += 1) {
    const next = `${base.slice(0, NAME_MAX - 3)} ${n}`;
    if (!taken.has(next.toLowerCase())) return next;
  }
  return base;
}

export function nextCustomId(customs: CustomLayout[]): string {
  const max = customs.reduce((m, c) => Math.max(m, Number(c.id.slice(1)) || 0), 0);
  return `c${max + 1}`;
}

export function addCustomLayout(
  customs: CustomLayout[],
  input: { name: string; base: InvoiceLayout; profile: LayoutProfile },
): { ok: true; customs: CustomLayout[]; added: CustomLayout } | { ok: false; error: string } {
  if (customs.length >= CUSTOM_LAYOUTS_MAX) return { ok: false, error: `You can keep up to ${CUSTOM_LAYOUTS_MAX} added layouts. Delete one first.` };
  const added: CustomLayout = { id: nextCustomId(customs), name: uniqueLayoutName(input.name, customs), base: input.base, profile: cleanProfile(input.profile) };
  return { ok: true, customs: [...customs, added], added };
}

export type DesignState = { layout: InvoiceLayout; profiles: LayoutProfiles; customs: CustomLayout[]; activeCustom: string };
export type DesignTarget = { builtin: InvoiceLayout } | { custom: string };

/** Put the values on screen back where they belong: the selected custom layout, or the built-in layout's profile. */
export function saveCurrent(state: DesignState, current: Record<string, unknown>): Pick<DesignState, "profiles" | "customs"> {
  const profile = cleanProfile(current);
  if (state.activeCustom && state.customs.some((c) => c.id === state.activeCustom)) {
    return { profiles: state.profiles, customs: state.customs.map((c) => (c.id === state.activeCustom ? { ...c, profile } : c)) };
  }
  return { profiles: { ...state.profiles, [state.layout]: profile }, customs: state.customs };
}

/** Choose a built-in or custom layout: remember what is on screen, then load the chosen layout's own values. */
export function switchDesign(
  state: DesignState,
  current: Record<string, unknown>,
  target: DesignTarget,
): { state: DesignState; load: LayoutProfile; fresh: boolean } {
  const kept = saveCurrent(state, current);
  if ("custom" in target) {
    const picked = kept.customs.find((c) => c.id === target.custom);
    if (!picked) return { state: { ...state, ...kept }, load: {}, fresh: false };
    return {
      state: { layout: picked.base, profiles: kept.profiles, customs: kept.customs, activeCustom: picked.id },
      load: { ...picked.profile },
      fresh: false,
    };
  }
  const saved = kept.profiles[target.builtin];
  if (saved && Object.keys(saved).length) {
    return { state: { layout: target.builtin, profiles: kept.profiles, customs: kept.customs, activeCustom: "" }, load: { ...saved }, fresh: false };
  }
  // A built-in layout opened for the first time starts from the values on screen, without another layout's custom style.
  const copy = freshLayoutProfile(current);
  return {
    state: { layout: target.builtin, profiles: { ...kept.profiles, [target.builtin]: copy }, customs: kept.customs, activeCustom: "" },
    load: { ...copy },
    fresh: true,
  };
}

/** Delete a custom layout; the screen goes back to its base built-in layout, keeping the values on screen. */
export function removeCustomLayout(state: DesignState, id: string): DesignState {
  const gone = state.customs.find((c) => c.id === id);
  const customs = state.customs.filter((c) => c.id !== id);
  if (!gone) return state;
  return { ...state, customs, activeCustom: state.activeCustom === id ? "" : state.activeCustom, layout: state.activeCustom === id ? gone.base : state.layout };
}

/** Where a file loaded with "Replace" goes: the selected custom layout, or the file's built-in layout. */
export function replaceDesign(
  state: DesignState,
  current: Record<string, unknown>,
  file: { layout: InvoiceLayout; profile: LayoutProfile },
): DesignState {
  const kept = saveCurrent(state, current);
  if (state.activeCustom) {
    return {
      layout: file.layout,
      profiles: kept.profiles,
      customs: kept.customs.map((c) => (c.id === state.activeCustom ? { ...c, base: file.layout, profile: cleanProfile(file.profile) } : c)),
      activeCustom: state.activeCustom,
    };
  }
  return { layout: file.layout, profiles: { ...kept.profiles, [file.layout]: cleanProfile(file.profile) }, customs: kept.customs, activeCustom: "" };
}
