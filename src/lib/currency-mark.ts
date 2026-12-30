/**
 * The currency mark printed in front of invoice amounts. It comes from `currencyMarkUrl` as a string:
 * an image (the new Dirham mark, the rupee mark or an image the company uploaded earlier), text (`text:$`, also a plain
 * old text value) or nothing (`none`). Every layout draws it through this one reading, so the size is the same everywhere.
 */
export type ParsedMark = { kind: "none" } | { kind: "image"; src: string } | { kind: "text"; text: string };

export function parseMark(mark: string | null | undefined): ParsedMark {
  const s = String(mark ?? "").trim();
  if (!s || s === "none") return { kind: "none" };
  if (s.startsWith("text:")) {
    const text = s.slice(5);
    return text ? { kind: "text", text } : { kind: "none" };
  }
  if (/^(\/|data:|https?:|blob:)/i.test(s)) return { kind: "image", src: s };
  return { kind: "text", text: s };
}

/** Length of a text mark in characters (the totals column is sized for it); 0 for an image or none. */
export function markTextLength(mark: string | null | undefined): number {
  const parsed = parseMark(mark);
  return parsed.kind === "text" ? [...parsed.text].length : 0;
}
