/** Fix 244: what the "Opening the books" screen says while it waits (pure, tested). */
export function openingNote(elapsedSec: number): string {
  const s = Math.max(0, Math.floor(Number(elapsedSec) || 0));
  if (s < 10) return "";
  if (s < 30) return `This is taking a little longer than usual (${s} s).`;
  return `This is taking longer than usual (${s} s). Large books or a slow disk can need a minute. The dashboard opens by itself after about 45 seconds, even if a figure is still missing.`;
}

/** Short, plain text of a failed load (no stack, no long SQL). */
export function failedWhy(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return text.replace(/\s+/g, " ").trim().slice(0, 140);
}
