export const DEFAULT_CATEGORIES: Array<{ name: string; prefix: string }> = [
  { name: "Chemicals", prefix: "CH" },
  { name: "Electrical & Automation", prefix: "EL" },
  { name: "Piping & Fittings", prefix: "FT" },
  { name: "Filtration & Membranes", prefix: "FL" },
  { name: "Pumps & Spares", prefix: "PM" },
  { name: "Tanks & Vessels", prefix: "VT" },
  { name: "Steel & Fabrication", prefix: "FR" },
  { name: "Instruments & Meters", prefix: "MT" },
  { name: "UV Systems", prefix: "UV" },
  { name: "General Consumables", prefix: "GN" },
];

export const DEFAULT_UNITS: Array<{ name: string; code: string }> = [
  { name: "Pieces", code: "PCS" },
  { name: "Kilograms", code: "KG" },
  { name: "Bags", code: "BAG" },
  { name: "Cans", code: "CAN" },
  { name: "Meters", code: "MTR" },
  { name: "Sets", code: "SET" },
  { name: "Numbers", code: "NOS" },
  { name: "Liters", code: "LTR" },
  { name: "Rolls", code: "ROLL" },
  { name: "Boxes", code: "BOX" },
  { name: "Cartons", code: "CTN" },
];

export function cleanPrefix(raw: string): string {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);
}

export function cleanUnitCode(raw: string): string {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
}

export function formatItemCode(prefix: string, sequence: number): string {
  const p = cleanPrefix(prefix);
  const n = Math.max(1, Math.floor(Number(sequence) || 1));
  return `${p}-${String(n).padStart(4, "0")}`;
}

/** Next sequence for a prefix. Existing codes such as EL-0009 make the next code EL-0010. */
export function nextSequence(prefix: string, codes: Iterable<string>): number {
  const p = cleanPrefix(prefix);
  if (p.length < 2) return 1;
  const re = new RegExp("^" + p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "-(\\d+)$", "i");
  let max = 0;
  for (const raw of codes) {
    const m = String(raw || "").trim().match(re);
    if (!m) continue;
    const n = parseInt(m[1], 10);
    if (n > max) max = n;
  }
  return max + 1;
}

/** Highest retained code plus one. nextNo is the start only when this prefix has no retained code. */
export function chooseItemSequence(prefix: string, codes: Iterable<string>, nextNo: number): number {
  const configured = Math.max(1, Math.floor(Number(nextNo) || 1));
  const p = cleanPrefix(prefix);
  if (p.length < 2) return configured;
  const re = new RegExp("^" + p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "-(\\d+)$", "i");
  let max = 0;
  let found = false;
  for (const raw of codes) {
    const m = String(raw || "").trim().match(re);
    if (!m) continue;
    found = true;
    const n = parseInt(m[1], 10);
    if (n > max) max = n;
  }
  return found ? max + 1 : configured;
}

export function salesDisplayName(name: string, salesName?: string | null): string {
  const sales = String(salesName || "").trim();
  return sales || String(name || "").trim();
}

export function clipSalesName(raw: string): { ok: true; value: string } | { ok: false; reason: string } {
  const value = String(raw || "").trim();
  if (value.length > 75) return { ok: false, reason: "Sales name must be 75 characters or less" };
  return { ok: true, value };
}
