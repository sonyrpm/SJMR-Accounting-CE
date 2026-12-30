/** Party codes: V/C + first letter + sequence. Existing records are never renumbered. */

export type PartyPrefix = "C" | "V";

export function partyLetter(name: string): string {
  const match = String(name || "").trim().match(/[A-Za-z]/);
  return match ? match[0].toUpperCase() : "X";
}

export function isManualPartyNumbering(value: unknown): boolean {
  return /^manual$/i.test(String(value ?? "").trim());
}

/** Next code for this prefix+letter. Sequences are independent (VA and VS do not share a counter). */
export function getNextCode(name: string, prefixChar: PartyPrefix, existingCodes: Iterable<string>): string {
  const codePrefix = prefixChar + partyLetter(name);
  let maxSeq = 0;
  const re = new RegExp("^" + codePrefix + "(\\d{3,})$", "i");
  for (const raw of existingCodes) {
    const m = String(raw || "").trim().match(re);
    if (!m) continue;
    const seq = parseInt(m[1], 10);
    if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
  }
  return codePrefix + String(maxSeq + 1).padStart(3, "0");
}

export function bumpPartyCode(code: string): string {
  const m = String(code || "").trim().match(/^([A-Za-z]{2})(\d+)$/);
  if (!m) return `${String(code || "").trim()}1`;
  const next = parseInt(m[2], 10) + 1;
  return m[1].toUpperCase() + String(next).padStart(Math.max(3, m[2].length), "0");
}
