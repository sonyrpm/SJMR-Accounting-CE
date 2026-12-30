/**
 * Fix 460. "Add as service item" from a typed invoice line.
 * The invoice opens the New item screen with: item type Service, unit NOS, a suggested service code and a suggested category.
 * After Save, "Go to the invoice" sends the new item back to that invoice line (BroadcastChannel, with a storage-event fallback).
 * Pure rules, no database. The codes are SUGGESTIONS (India SAC / UN CPC group 9987); the owner or the tax adviser decides.
 */
export type ServiceCodeSuggestion = { code: string; name: string; hint: string; words: string };

export const SERVICE_CODE_SUGGESTIONS: ServiceCodeSuggestion[] = [
  { code: "998717", name: "Maintenance and repair of commercial and industrial machinery", hint: "RO plant / water treatment plant maintenance, service, repair, AMC", words: "ro reverse osmosis plant machine water treatment industrial commercial maintenance service servicing repair amc annual contract membrane cleaning" },
  { code: "998715", name: "Maintenance and repair of electrical household appliances", hint: "Household RO / water purifier, AC, washing machine repair", words: "household home domestic purifier ro appliance ac repair service" },
  { code: "998719", name: "Maintenance and repair of other machinery and equipment", hint: "Machinery not listed above", words: "other machinery equipment maintenance repair service" },
  { code: "998732", name: "Installation of industrial machinery and equipment", hint: "Installation and commissioning of an RO plant or other machinery", words: "installation install commissioning setup fitting ro plant machine" },
  { code: "998729", name: "Repair of other goods", hint: "Repair of goods that are not machinery", words: "repair other goods" },
];

export function serviceCodeSuggestions(query: string, limit = 6): ServiceCodeSuggestion[] {
  const q = query.trim().toLowerCase();
  if (!q) return SERVICE_CODE_SUGGESTIONS.slice(0, limit);
  const words = q.split(/\s+/).filter(Boolean);
  const hay = (s: ServiceCodeSuggestion) => `${s.code} ${s.name} ${s.hint} ${s.words}`.toLowerCase();
  return SERVICE_CODE_SUGGESTIONS.filter((s) => words.every((w) => hay(s).includes(w))).slice(0, limit);
}

/** Best service code for a typed name, or "" when nothing fits. */
export function guessServiceCode(name: string): string {
  const n = ` ${name.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  // Fix 474: a short word (RO) must be a whole word; longer words still match as a word start (install -> installation).
  // Before, " ro" matched the start of any word, so "Roof repair" or "Room cleaning" got the RO plant code.
  const has = (...w: string[]) => w.some((x) => n.includes(` ${x} `) || (x.length > 2 && n.includes(` ${x}`)));
  if (has("install", "installation", "commissioning")) return "998732";
  if (has("household", "home", "domestic")) return "998715";
  if (has("maintenance", "maint", "service", "servicing", "repair", "amc", "cleaning")) {
    if (has("ro", "plant", "machine", "machinery", "membrane", "water", "pump", "industrial")) return "998717";
    return "998719";
  }
  return "";
}

const CATEGORY_WORDS = ["service", "services", "maintenance", "repair", "labour", "labor", "amc"];

/** The active category whose name says service / maintenance / repair; "" when none (the user picks). */
export function guessServiceCategory<T extends { id: string; name: string; isActive?: boolean }>(categories: T[]): string {
  const live = categories.filter((c) => c.isActive !== false);
  for (const word of CATEGORY_WORDS) {
    const hit = live.find((c) => c.name.toLowerCase().split(/[^a-z]+/).includes(word));
    if (hit) return hit.id;
  }
  return "";
}

/** The unit for a new service: NOS when the books have it, else the first active unit whose code or name says number / piece. */
export function guessServiceUnit<T extends { code: string; name: string; isActive?: boolean }>(units: T[]): string {
  const live = units.filter((u) => u.isActive !== false);
  const nos = live.find((u) => u.code.toUpperCase() === "NOS") || live.find((u) => /^(nos|no|numbers?)$/i.test(u.name.trim()));
  if (nos) return nos.code;
  const pcs = live.find((u) => /^(pcs|pc|piece|pieces|each|ea)$/i.test(u.code) || /^(pieces?|each)$/i.test(u.name.trim()));
  return pcs ? pcs.code : "NOS";
}

export const ITEM_FOR_LINE_CHANNEL = "sjmr-item-for-line";
export const ITEM_FOR_LINE_KEY = "sjmr.item-for-line";

/** Ticket that ties the New item window to one line of one open invoice. */
export function lineTicket(formId: string, lineId: string): string {
  return `${formId}:${lineId}`.replace(/[^A-Za-z0-9:_-]/g, "").slice(0, 160);
}

export type ItemForLine = { ticket: string; itemId: string; at: number };

export function parseItemForLine(raw: unknown): ItemForLine | null {
  let v = raw;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { return null; } }
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.ticket !== "string" || typeof o.itemId !== "string" || !o.ticket || !o.itemId) return null;
  const at = typeof o.at === "number" ? o.at : 0;
  return { ticket: o.ticket, itemId: o.itemId, at };
}

/** Send the saved item back to the invoice that asked for it. */
export function sendItemForLine(ticket: string, itemId: string): void {
  const msg: ItemForLine = { ticket, itemId, at: Date.now() };
  try { const ch = new BroadcastChannel(ITEM_FOR_LINE_CHANNEL); ch.postMessage(msg); ch.close(); } catch { /* old browser */ }
  try { localStorage.setItem(ITEM_FOR_LINE_KEY, JSON.stringify(msg)); } catch { /* storage blocked */ }
}

/** Listen for items sent back; returns the stop function. A message older than 10 minutes is ignored. */
export function listenItemForLine(onItem: (m: ItemForLine) => void): () => void {
  const seen = new Set<string>();
  const take = (raw: unknown) => {
    const m = parseItemForLine(raw);
    if (!m || Date.now() - m.at > 600_000) return;
    const key = `${m.ticket}|${m.itemId}|${m.at}`;
    if (seen.has(key)) return;
    seen.add(key);
    onItem(m);
  };
  let ch: BroadcastChannel | null = null;
  try { ch = new BroadcastChannel(ITEM_FOR_LINE_CHANNEL); ch.onmessage = (e) => take(e.data); } catch { ch = null; }
  const onStorage = (e: StorageEvent) => { if (e.key === ITEM_FOR_LINE_KEY && e.newValue) take(e.newValue); };
  window.addEventListener("storage", onStorage);
  return () => { try { ch?.close(); } catch { /* ignore */ } window.removeEventListener("storage", onStorage); };
}

/** Path of the New item screen for a service from an invoice line. */
export type ServiceFor = "invoice" | "bill" | "order";
export function serviceCreatePath(name: string, ticket: string, forDoc: ServiceFor = "invoice"): string {
  const q: Record<string, string> = { create: "1", name: name.trim(), kind: "service", back: ticket };
  if (forDoc !== "invoice") q.for = forDoc; // Fix 462: the purchase bill / order uses the same screen
  return `/inventory?${new URLSearchParams(q)}`;
}

/** Fix 462: words for the "Go to ..." button after Save. */
export function serviceBackLabel(forDoc: string | undefined): string {
  return forDoc === "bill" ? "purchase bill" : forDoc === "order" ? "purchase order" : "invoice";
}
