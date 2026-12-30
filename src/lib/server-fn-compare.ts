// Comparing two answers of the same books action (Fix 117 self-check). Pure functions, no imports.

/** JSON with sorted keys, so two equal answers print the same text. */
export function stableJson(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v as Record<string, unknown>).sort()) out[key] = norm((v as Record<string, unknown>)[key]);
      return out;
    }
    return v;
  };
  return JSON.stringify(norm(value === undefined ? null : JSON.parse(JSON.stringify(value))));
}

/** The first place two answers differ, as a short note. */
export function firstDifference(a: string, b: string): string {
  if (a === b) return "";
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  const from = Math.max(0, i - 30);
  return `window: …${a.slice(from, i + 40)} · main PC: …${b.slice(from, i + 40)}`;
}
