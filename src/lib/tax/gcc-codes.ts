const EMIRATE: Record<string, string> = {
  "abu dhabi": "AB", auh: "AB", ajman: "AJ", ajm: "AJ", dubai: "DU", dxb: "DU", fujairah: "FU", fuj: "FU",
  "ras al khaimah": "RA", "ras al-khaimah": "RA", rak: "RA", sharjah: "SH", shj: "SH", "umm al quwain": "UM", "umm al-quwain": "UM", uaq: "UM",
};
export const GCC = ["AE", "SA", "BH", "KW", "OM", "QA"] as const;
const GCC_NAMES: Record<string, string> = { "united arab emirates": "AE", uae: "AE", "saudi arabia": "SA", ksa: "SA", bahrain: "BH", kuwait: "KW", oman: "OM", qatar: "QA" };

/** Emirate code for a place name like "Ajman", "Ajman (AJM)" or "AJM"; "" when it is not an emirate. */
export function emirateCode(place: string): string {
  const raw = String(place || "").trim().toLowerCase();
  if (!raw) return "";
  if (EMIRATE[raw]) return EMIRATE[raw];
  const inner = /\(([^)]+)\)/.exec(raw)?.[1]?.trim();
  if (inner && EMIRATE[inner]) return EMIRATE[inner];
  const outer = raw.replace(/\([^)]*\)/g, "").trim();
  return EMIRATE[outer] || "";
}

/** GCC country code for a place or country name/code; "" otherwise. */
export function gccCode(value: string): string {
  const raw = String(value || "").trim().toLowerCase().replace(/\([^)]*\)/g, "").trim();
  if (!raw) return "";
  if ((GCC as readonly string[]).includes(raw.toUpperCase())) return raw.toUpperCase();
  return GCC_NAMES[raw] || "";
}
