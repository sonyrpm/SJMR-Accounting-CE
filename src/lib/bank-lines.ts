/** One saved bank-details line. A `label: value` line keeps both parts; anything else stays verbatim. */
export type BankDetailLine = { label: string; value: string; raw: string };

export function bankDetailLines(text: string | null | undefined): BankDetailLine[] {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((raw) => {
      const idx = raw.indexOf(":");
      if (idx > 0 && idx <= 32) {
        const label = raw.slice(0, idx).trim();
        const value = raw.slice(idx + 1).trim();
        if (label && value) return { label, value, raw };
      }
      return { label: "", value: "", raw };
    });
}

/** Heading plus one row per saved line, in millimetres. Used only to leave room in the page budget. */
export function bankDetailsBlockMm(lineCount: number) {
  const n = Math.max(0, Math.floor(Number(lineCount) || 0));
  if (!n) return 0;
  return 5.2 + n * 4.4;
}
