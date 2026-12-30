/**
 * Fix 63 — the desktop bridge (window.sjmrOffice) exists only in the program's own window.
 * A hidden frame used to build a PDF has no bridge of its own, so on the main PC the Developer (SuperAdmin)
 * could not prove it is the main PC from inside that frame and the document never loaded.
 * A frame of this same program may use its parent window's bridge. Another site cannot (the access throws).
 */
export type OfficeBridge = { hostPdfToken?: () => Promise<string> } & Record<string, unknown>;
type WindowLike = { sjmrOffice?: OfficeBridge; parent?: WindowLike | null };

export function officeBridge(win?: WindowLike | null): OfficeBridge | undefined {
  const w = win === undefined ? (typeof window === "undefined" ? undefined : (window as unknown as WindowLike)) : win || undefined;
  if (!w) return undefined;
  try {
    if (w.sjmrOffice) return w.sjmrOffice;
  } catch {
    return undefined;
  }
  try {
    const parent = w.parent;
    if (parent && parent !== w && parent.sjmrOffice) return parent.sjmrOffice;
  } catch {
    /* the parent is another origin: no bridge */
  }
  return undefined;
}
