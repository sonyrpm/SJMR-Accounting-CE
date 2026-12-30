/**
 * Fix 233: multi-line "Extra" text on invoice lines.
 * Ctrl+Enter in the Extra box starts a new line. Pressing Ctrl+Enter before typing (the text starts with a new line) prints
 * the extra text under the item, without brackets. Otherwise it prints after the item in brackets, as before.
 * The leading new line is the only marker; it is kept when the line is saved.
 */
export type ExtraParts = { below: boolean; text: string; lines: string[] };

/** Saved form of the Extra text: Windows line ends made plain, blank edge lines and trailing spaces removed, a leading new line kept. */
export function normalizeExtra(raw: unknown): string {
  const text = String(raw ?? "").replace(/\r\n?/g, "\n");
  const below = /^[ \t]*\n/.test(text);
  const lines = text.split("\n").map((line) => line.replace(/[ \t]+$/g, ""));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.length) return "";
  lines[0] = lines[0].replace(/^[ \t]+/, "");
  const body = lines.join("\n");
  return below ? `\n${body}` : body;
}

export function extraParts(raw: unknown): ExtraParts {
  const saved = normalizeExtra(raw);
  const below = saved.startsWith("\n");
  const text = below ? saved.slice(1) : saved;
  return { below, text, lines: text ? text.split("\n") : [] };
}

/** Plain text of a line for places that cannot draw line breaks (one line, extra in brackets or after a dash). */
export function extraPlainText(name: string, raw: unknown): string {
  const ex = extraParts(raw);
  if (!ex.text) return name;
  const flat = ex.lines.join(", ");
  return ex.below ? `${name} - ${flat}` : `${name} (${flat})`;
}

/** How a new line is typed in an Extra box here. A phone or tablet keyboard has no Ctrl key, so there it is plain Enter. */
export function extraKeys() {
  const touch = typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(max-width: 640px), (hover: none) and (pointer: coarse)").matches;
  return { touch, key: touch ? "Enter" : "Ctrl+Enter" };
}
