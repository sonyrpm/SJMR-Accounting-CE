/**
 * Fix 830: smart party import (customers and suppliers, imported separately). Pure rules shared by the check and the save:
 * column matching, the clean name used for duplicate checks, spelling closeness, and the result of each file row.
 * A party already in the books is never added again: only its EMPTY contact fields are filled. Close spellings, a code
 * used by another name, or the same phone / email under another name wait for the user's Same / Different choice.
 */
import { cleanCreditLimit, cleanTermsDays } from "./payment-terms.ts";

export type PartySide = "customer" | "supplier";
export type ImportField =
  | "name" | "code" | "name_ar" | "phone" | "phone2" | "mobile" | "fax" | "whatsapp" | "email" | "address" | "city" | "place" | "po_box"
  | "trn" | "contact_person" | "terms_days" | "credit_limit" | "opening_balance" | "notes";

/** The fields "fill missing contact details" may write into an existing party (never the name, code, tax number, terms or balance). */
export const CONTACT_FIELDS: readonly ImportField[] = ["phone", "phone2", "mobile", "fax", "whatsapp", "email", "address", "city", "po_box", "contact_person"];

export const PARTY_IMPORT_MAX_ROWS = 5000;
/** Names at least this alike (0..1) wait for the user's confirmation. */
export const SIMILAR_NAME = 0.85;

type FieldDef = { key: ImportField; label: string; aliases: string[] };

const MOBILE_ALIASES = ["mobile", "mobile no", "mob", "mob no", "cell", "gsm"];

const FIELD_DEFS: FieldDef[] = [
  { key: "name", label: "Name", aliases: ["name", "customer name", "customer", "supplier name", "supplier", "vendor name", "vendor", "party name", "party", "company name", "company", "account name"] },
  { key: "code", label: "Code", aliases: ["code", "customer code", "supplier code", "vendor code", "party code", "cust code", "account code", "id"] },
  { key: "name_ar", label: "Arabic name", aliases: ["arabic name", "name arabic", "name ar", "name in arabic"] },
  { key: "phone", label: "Phone", aliases: ["phone", "phone 1", "phone1", "telephone", "telephone 1", "tel", "tel no", "landline", "office phone", "phone no"] },
  { key: "phone2", label: "Phone 2", aliases: ["phone 2", "phone2", "telephone 2", "tel 2", "phone no 2", "second phone"] },
  { key: "mobile", label: "Contact mobile", aliases: ["contact mobile", "mobile", "mobile no", "mob", "mob no", "cell", "gsm"] },
  { key: "fax", label: "Fax", aliases: ["fax", "fax no", "fax number"] },
  { key: "whatsapp", label: "WhatsApp", aliases: ["whatsapp", "whatsapp no", "whatsapp number", "wa"] },
  { key: "email", label: "Email", aliases: ["email", "e mail", "email id", "e mail id", "mail", "email address"] },
  { key: "address", label: "Address", aliases: ["address", "addr", "address 1", "address line 1", "street", "location"] },
  { key: "city", label: "City / area", aliases: ["city", "area", "city area", "town"] },
  { key: "place", label: "Place of supply", aliases: ["emirate", "state", "place of supply", "pos", "region"] },
  { key: "po_box", label: "PO Box", aliases: ["po box", "pobox", "p o box", "box"] },
  { key: "trn", label: "Tax number", aliases: ["trn", "trn no", "tax no", "tax number", "vat", "vat no", "vat number", "gstin", "gst no", "tax id", "tax registration number"] },
  { key: "contact_person", label: "Contact person", aliases: ["contact person", "contact", "contact name", "attention", "attn"] },
  { key: "terms_days", label: "Payment terms (days)", aliases: ["payment terms days", "payment terms", "credit days", "terms", "due days"] },
  { key: "credit_limit", label: "Credit limit", aliases: ["credit limit", "limit"] },
  { key: "opening_balance", label: "Opening balance", aliases: ["opening balance", "op bal", "opening", "balance", "ob"] },
  { key: "notes", label: "Notes", aliases: ["notes", "note", "remarks", "remark", "comments", "comment"] },
];

export type FieldOptions = { withPlace: boolean; placeLabel?: string; taxIdLabel?: string };

/** The columns a side can import. Community Edition: no WhatsApp column. Customers have Fax; suppliers have none. The place column only where the books keep one. */
export function importFields(side: PartySide, opts: FieldOptions): FieldDef[] {
  return FIELD_DEFS.filter((f) => {
    if (f.key === "whatsapp" || (f.key === "fax" && side !== "customer")) return false;
    if (f.key === "mobile" && side === "customer") return false; // customers keep a second number as Phone 2
    if (f.key === "place" && !opts.withPlace) return false;
    return true;
  }).map((f) => {
    if (f.key === "phone2" && side === "customer") return { ...f, aliases: [...f.aliases, ...MOBILE_ALIASES] };
    if (f.key === "place" && opts.placeLabel) return { ...f, label: opts.placeLabel };
    if (f.key === "trn" && opts.taxIdLabel) return { ...f, label: opts.taxIdLabel, aliases: [...f.aliases, normHeader(opts.taxIdLabel)] };
    return f;
  });
}

export function normHeader(text: string): string {
  return String(text ?? "").toLowerCase().replace(/[*_.:#\-/()]+/g, " ").replace(/\s+/g, " ").trim();
}

/** Each file column to an SJMR field ("" = not imported). A field is taken by the first column that matches it. */
export function autoMatchColumns(headers: string[], side: PartySide, opts: FieldOptions): Record<string, ImportField | ""> {
  const fields = importFields(side, opts);
  const taken = new Set<ImportField>();
  const out: Record<string, ImportField | ""> = {};
  for (const header of headers) {
    const h = normHeader(header);
    const hit = fields.find((f) => !taken.has(f.key) && (normHeader(f.label) === h || f.aliases.includes(h)));
    out[header] = hit ? hit.key : "";
    if (hit) taken.add(hit.key);
  }
  return out;
}

const LEGAL_WORDS = new Set(["llc", "fze", "fzc", "fzco", "fz", "est", "establishment", "co", "company", "wll", "spc", "ltd", "limited", "plc", "inc", "the"]);

/** The name used for duplicate checks: capitals, spaces, dots and legal endings (LLC, L.L.C, FZE, Est., Co.) do not count. */
export function cleanPartyName(name: string): string {
  const words = String(name ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[.'’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter((w) => w && !LEGAL_WORDS.has(w));
  return words.join(" ");
}

/** How alike two clean names are, 0..1 (1 - edits / longer length), ignoring spaces. Below `floor` it may stop early and return 0. */
export function nameSimilarity(a: string, b: string, floor = 0): number {
  const x = a.replace(/ /g, "");
  const y = b.replace(/ /g, "");
  if (!x || !y) return 0;
  if (x === y) return 1;
  const longest = Math.max(x.length, y.length);
  const maxEdits = floor > 0 ? Math.floor((1 - floor) * longest) : longest;
  if (Math.abs(x.length - y.length) > maxEdits) return 0;
  let prev = new Array<number>(y.length + 1);
  let cur = new Array<number>(y.length + 1);
  for (let j = 0; j <= y.length; j++) prev[j] = j;
  for (let i = 1; i <= x.length; i++) {
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > maxEdits) return 0;
    [prev, cur] = [cur, prev];
  }
  return 1 - prev[y.length] / longest;
}

/** Phone numbers compare by their last 9 digits (050 123 4567, +971 50 1234567 and 00971501234567 are the same). */
export function phoneKey(raw: string): string {
  const d = String(raw ?? "").replace(/\D/g, "");
  return d.length >= 7 ? d.slice(-9) : "";
}

export function taxKey(raw: string): string {
  return String(raw ?? "").toUpperCase().replace(/[\s\-.]/g, "");
}

/**
 * Fix 831: a number Excel already cut to its E+ form (1.00123E+14 for a 15-digit TRN, when a CSV is saved or a General cell is
 * copied as shown). The lost digits cannot be read back, so such a value is never saved.
 */
export function lostDigits(raw: unknown): boolean {
  return /^[+-]?\d+(?:[.,]\d+)?e[+-]?\d+$/i.test(String(raw ?? "").trim());
}

/** Fields that hold a number to keep digit by digit; a value in E+ form stops the row. */
const DIGIT_FIELDS: ImportField[] = ["trn", "code", "phone", "phone2", "mobile", "fax", "whatsapp", "po_box"];
const PHONE_FIELDS: ImportField[] = ["phone", "phone2", "mobile", "fax", "whatsapp"];

/**
 * Fix 831: a number an earlier Excel step already damaged: still in E+ form, or turned back into digits with the lost ones as zeros
 * (100000000000000, 101000000000000 for a tax number; 972000000000 for a phone). A real number never ends in such a run of zeros.
 */
export function damagedNumber(field: ImportField, raw: unknown): boolean {
  const text = String(raw ?? "").trim();
  if (!text) return false;
  if (lostDigits(text)) return true;
  if (!/^[+\d\s().-]+$/.test(text)) return false;
  const digits = text.replace(/\D/g, "");
  if (field === "trn") return digits.length >= 10 && /^\d{1,5}0{8,}$/.test(digits);
  if (PHONE_FIELDS.includes(field)) return digits.length >= 9 && /^\d{1,5}0{7,}$/.test(digits);
  return false;
}

export type ExistingParty = {
  id: string;
  code: string;
  name: string;
  taxId: string;
  /** Saved contact values by import field (only the CONTACT_FIELDS are read). */
  contact: Partial<Record<ImportField, string>>;
};

export type PlaceOption = { id: string; name: string; code?: string };

export type RowStatus = "new" | "fill" | "skip" | "confirm" | "problem" | "repeated";
export type MatchBy = "tax" | "code" | "name" | "similar" | "contact";

export type RowCheck = {
  /** Row number in the file (the heading is row 1). */
  row: number;
  name: string;
  status: RowStatus;
  /** One plain sentence for the screen. */
  reason: string;
  match?: { id: string; code: string; name: string; by: MatchBy; score?: number };
  /** Contact fields that would be written into the existing party (status fill, or confirm when Same is chosen). */
  fill?: ImportField[];
  /** The value each filled field gets (a phone number may move to the other empty phone column). */
  fillValues?: Partial<Record<ImportField, string>>;
  values: Partial<Record<ImportField, string>>;
  /** Cleaned values ready to save. */
  clean?: CleanValues;
  otherSide?: { code: string; name: string };
  /** Confirm against an earlier row of the same file (same name, different phone or tax number): Same skips this row. */
  fileRow?: number;
};

export type CleanValues = {
  placeId: string;
  taxId: string;
  whatsapp: string;
  termsDays: number | null;
  creditLimit: number | null;
  openingBalance: number;
};

export type CheckContext = {
  side: PartySide;
  existing: ExistingParty[];
  /** Parties of the other side (suppliers when importing customers), for an information note only. */
  otherSide?: ExistingParty[];
  places: PlaceOption[];
  withPlace: boolean;
  placeLabel?: string;
  taxIdLabel?: string;
  /** The tax pack's check of a tax number (country-neutral: the server passes the open company's check). */
  checkTaxId: (raw: string) => { ok: true; taxId: string; stateCode?: string } | { ok: false; error: string };
  /** WhatsApp number check (customers). */
  checkWhatsApp?: (raw: string) => { ok: true; digits: string } | { ok: false; error: string };
  /** The row number of each record in the file (when the heading is not row 1 or empty rows were left out). Default: index + 2. */
  rowNumbers?: number[];
};

/** One file row's values by field, trimmed; columns mapped to "" are left out. */
export function readImportRow(raw: Record<string, unknown>, mapping: Record<string, ImportField | "">): Partial<Record<ImportField, string>> {
  const out: Partial<Record<ImportField, string>> = {};
  for (const [header, field] of Object.entries(mapping || {})) {
    if (!field) continue;
    const value = String(raw?.[header] ?? "").replace(/\s+/g, " ").trim();
    if (value && !out[field]) out[field] = value;
  }
  return out;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** An amount typed in a file: 1,250.50, -300 or (300) for minus. NaN when it is not a number. */
export function importAmount(raw: string): number {
  const text = String(raw ?? "").replace(/,/g, "").trim();
  if (!text) return 0;
  const minus = /^\(.*\)$/.test(text);
  const n = Number(minus ? text.slice(1, -1) : text);
  if (!Number.isFinite(n)) return Number.NaN;
  return minus ? -n : n;
}

function findPlace(places: PlaceOption[], raw: string): PlaceOption | undefined {
  const key = cleanPartyName(raw).replace(/ /g, "");
  if (!key) return undefined;
  return places.find((p) => cleanPartyName(p.name).replace(/ /g, "") === key || (p.code && p.code.toLowerCase() === raw.trim().toLowerCase()));
}

function validate(values: Partial<Record<ImportField, string>>, ctx: CheckContext): { problem: string } | { clean: CleanValues } {
  if (!values.name) return { problem: "The name is empty." };
  if (values.name.length > 200) return { problem: "The name is longer than 200 characters." };
  if (values.code && values.code.length > 40) return { problem: "The code is longer than 40 characters." };
  for (const f of DIGIT_FIELDS) {
    if (!damagedNumber(f, values[f]) && !lostDigits(values[f])) continue;
    const label = f === "trn" ? ctx.taxIdLabel || "Tax number" : fieldLabel(f, ctx.side);
    const how = lostDigits(values[f]) ? "it shows as an E+ number" : "its last digits are all zeros";
    return { problem: `${label} ${values[f]} lost its digits in Excel (${how}). Type the full number in a Text cell and import again.` };
  }
  let taxId = "";
  if (values.trn) {
    const checked = ctx.checkTaxId(values.trn);
    if (!checked.ok) return { problem: checked.error };
    taxId = checked.taxId;
  }
  if (values.email && !EMAIL.test(values.email)) return { problem: `Email ${values.email} does not look like name@domain.` };
  for (const f of ["phone", "phone2", "mobile", "fax"] as const) {
    const v = values[f];
    if (v && (!/^[+\d\s()./-]+$/.test(v) || v.replace(/\D/g, "").length < 6)) return { problem: `${f === "phone" ? "Phone" : f === "phone2" ? "Phone 2" : f === "mobile" ? "Contact mobile" : "Fax"} ${v} is not a phone number.` };
  }
  let whatsapp = "";
  if (values.whatsapp) {
    const checked = ctx.checkWhatsApp ? ctx.checkWhatsApp(values.whatsapp) : { ok: true as const, digits: values.whatsapp };
    if (!checked.ok) return { problem: `WhatsApp ${values.whatsapp}: ${checked.error}` };
    whatsapp = checked.digits;
  }
  let placeId = "";
  if (values.place && ctx.withPlace) {
    const place = findPlace(ctx.places, values.place);
    if (!place) return { problem: `${ctx.placeLabel || "Place of supply"} ${values.place} is not in the list.` };
    placeId = place.id;
  }
  let terms: { termsDays: number | null; creditLimit: number | null };
  try {
    terms = { termsDays: cleanTermsDays(values.terms_days), creditLimit: cleanCreditLimit(values.credit_limit ? String(importAmount(values.credit_limit)) : "") };
  } catch (err) {
    return { problem: err instanceof Error ? `${err.message}.` : "Payment terms or credit limit is not valid." };
  }
  const { termsDays, creditLimit } = terms;
  const openingBalance = importAmount(values.opening_balance || "");
  if (!Number.isFinite(openingBalance)) return { problem: `Opening balance ${values.opening_balance} is not a number.` };
  return { clean: { placeId, taxId, whatsapp, termsDays, creditLimit, openingBalance } };
}

/**
 * What fills an existing party: each contact field the file has and the saved party has empty. Phone numbers: a number the party
 * does not have yet goes into its own empty column, else into the other empty phone column (Phone, then Phone 2) — never over a saved one.
 */
export function contactFill(party: ExistingParty, values: Partial<Record<ImportField, string>>, side: PartySide, taxId = ""): Partial<Record<ImportField, string>> {
  const out: Partial<Record<ImportField, string>> = {};
  // A checked tax number fills an empty one; a saved tax number is never changed, unless Excel had damaged it (Fix 831): then the
  // full one replaces it. A damaged saved phone counts as an empty column the same way.
  if (taxId && (!taxKey(party.taxId) || damagedNumber("trn", party.taxId))) out.trn = taxId;
  const empty = (f: ImportField) => !String(party.contact[f] ?? "").trim() || damagedNumber(f, party.contact[f]);
  for (const f of CONTACT_FIELDS) {
    if (f === "phone" || f === "phone2" || f === "mobile") continue;
    if ((f === "whatsapp" || f === "fax") && side !== "customer") continue;
    if (values[f] && empty(f)) out[f] = values[f];
  }
  const known = new Set((["phone", "phone2", "mobile", "fax", "whatsapp"] as const).filter((f) => !damagedNumber(f, party.contact[f])).map((f) => phoneKey(party.contact[f] || "")).filter(Boolean));
  const left: string[] = [];
  for (const f of side === "customer" ? (["phone", "phone2"] as const) : (["phone", "phone2", "mobile"] as const)) {
    const v = values[f];
    const k = phoneKey(v || "");
    if (!v || !k || known.has(k)) continue;
    known.add(k);
    if (empty(f)) out[f] = v;
    else left.push(v);
  }
  for (const v of left) {
    const slot = (["phone", "phone2"] as const).find((f) => empty(f) && !out[f]);
    if (!slot) break;
    out[slot] = v;
  }
  return out;
}

/** Every field an existing party can get filled, in a fixed order. */
export const FILL_FIELDS: ImportField[] = [...CONTACT_FIELDS, "trn"];

/** The fields contactFill would write, in a fixed order. */
export function missingContact(party: ExistingParty, values: Partial<Record<ImportField, string>>, side: PartySide, taxId = ""): ImportField[] {
  const plan = contactFill(party, values, side, taxId);
  return FILL_FIELDS.filter((f) => plan[f]);
}

type Index = {
  byTax: Map<string, ExistingParty>;
  byCode: Map<string, ExistingParty>;
  byName: Map<string, ExistingParty>;
  byContact: Map<string, ExistingParty>;
  byLength: Map<number, { party: ExistingParty; key: string }[]>;
};

function buildIndex(parties: ExistingParty[]): Index {
  const idx: Index = { byTax: new Map(), byCode: new Map(), byName: new Map(), byContact: new Map(), byLength: new Map() };
  for (const p of parties) {
    const t = taxKey(p.taxId);
    if (t && !idx.byTax.has(t)) idx.byTax.set(t, p);
    const c = p.code.trim().toLowerCase();
    if (c && !idx.byCode.has(c)) idx.byCode.set(c, p);
    const key = cleanPartyName(p.name);
    if (key) {
      const flat = key.replace(/ /g, "");
      if (!idx.byName.has(flat)) idx.byName.set(flat, p);
      const list = idx.byLength.get(flat.length) || [];
      list.push({ party: p, key: flat });
      idx.byLength.set(flat.length, list);
    }
    for (const f of ["phone", "phone2", "mobile", "fax", "whatsapp"] as const) {
      const k = phoneKey(p.contact[f] || "");
      if (k && !idx.byContact.has(`p:${k}`)) idx.byContact.set(`p:${k}`, p);
    }
    const mail = String(p.contact.email || "").trim().toLowerCase();
    if (mail && !idx.byContact.has(`e:${mail}`)) idx.byContact.set(`e:${mail}`, p);
  }
  return idx;
}

function mostAlike(idx: Index, flat: string): { party: ExistingParty; score: number } | null {
  if (flat.length < 4) return null;
  const spread = Math.floor((1 - SIMILAR_NAME) * flat.length) + 1;
  let best: { party: ExistingParty; score: number } | null = null;
  for (let len = flat.length - spread; len <= flat.length + spread; len++) {
    for (const cand of idx.byLength.get(len) || []) {
      const score = nameSimilarity(flat, cand.key, SIMILAR_NAME);
      if (score >= SIMILAR_NAME && (!best || score > best.score)) best = { party: cand.party, score };
    }
  }
  return best;
}

function contactMatch(idx: Index, values: Partial<Record<ImportField, string>>): { party: ExistingParty; what: string } | null {
  for (const f of ["phone", "phone2", "mobile", "fax", "whatsapp"] as const) {
    const k = phoneKey(values[f] || "");
    const hit = k ? idx.byContact.get(`p:${k}`) : undefined;
    if (hit) return { party: hit, what: `${fieldLabel(f, "customer").toLowerCase()} ${values[f]}` };
  }
  const mail = String(values.email || "").trim().toLowerCase();
  const hit = mail ? idx.byContact.get(`e:${mail}`) : undefined;
  return hit ? { party: hit, what: `email ${values.email}` } : null;
}

/** The customer screen calls its second number Phone 2; suppliers have Mobile. */
function fieldLabel(f: ImportField, side: PartySide): string {
  if (f === "phone2") return "Phone 2";
  if (f === "mobile" && side === "customer") return "Mobile";
  return FIELD_DEFS.find((d) => d.key === f)?.label || f;
}

const pct = (score: number) => `${Math.floor(score * 100)}%`;

/** Two rows with one name differ when both have a tax number and they are not equal, or both have phone numbers and none is shared. */
function differs(first: { values: Partial<Record<ImportField, string>>; taxId: string }, values: Partial<Record<ImportField, string>>, taxId: string): boolean {
  if (first.taxId && taxId && first.taxId !== taxId) return true;
  const phones = (v: Partial<Record<ImportField, string>>) => (["phone", "phone2", "mobile", "fax", "whatsapp"] as const).map((f) => phoneKey(v[f] || "")).filter(Boolean);
  const a = phones(first.values);
  const b = phones(values);
  return a.length > 0 && b.length > 0 && !b.some((k) => a.includes(k));
}

/** Every file row's result. Nothing is saved here; the save runs this same check again on the server. */
export function checkPartyRows(rows: Record<string, unknown>[], mapping: Record<string, ImportField | "">, ctx: CheckContext): RowCheck[] {
  const noun = ctx.side === "customer" ? "customer" : "supplier";
  const taxLabel = ctx.taxIdLabel || "tax number";
  const idx = buildIndex(ctx.existing);
  const other = ctx.otherSide?.length ? buildIndex(ctx.otherSide) : null;
  const seenTax = new Map<string, number>();
  const seenCode = new Map<string, number>();
  const seenName = new Map<string, { row: number; name: string; values: Partial<Record<ImportField, string>>; taxId: string }>();
  const out: RowCheck[] = [];
  rows.forEach((raw, i) => {
    const row = ctx.rowNumbers?.[i] ?? i + 2;
    const values = readImportRow(raw, mapping);
    const name = values.name || "";
    const checked = validate(values, ctx);
    if ("problem" in checked) {
      out.push({ row, name, status: "problem", reason: checked.problem, values });
      return;
    }
    const clean = checked.clean;
    const t = taxKey(clean.taxId);
    const c = (values.code || "").toLowerCase();
    const flat = cleanPartyName(name).replace(/ /g, "");
    const sameName = flat ? seenName.get(flat) : undefined;
    const earlier = (t && seenTax.get(t)) || (c && seenCode.get(c)) || (sameName && !differs(sameName, values, t) ? sameName.row : 0);
    if (earlier) {
      out.push({ row, name, status: "repeated", reason: `Same ${noun} as row ${earlier} in this file. Only the first row is used.`, values, clean });
      return;
    }
    if (sameName) {
      // same name, but another phone or tax number: maybe two different parties with one name (two "Mr Mohammed")
      out.push({
        row, name, status: "confirm", values, clean, fileRow: sameName.row,
        match: { id: "", code: `row ${sameName.row}`, name: sameName.name, by: "name" },
        reason: `Same name as row ${sameName.row} in this file, but a different phone or ${taxLabel}. Same skips this row; Different adds it as another ${noun}.`,
      });
      return;
    }
    if (t) seenTax.set(t, row);
    if (c) seenCode.set(c, row);
    if (flat) seenName.set(flat, { row, name, values, taxId: t });

    const base: RowCheck = { row, name, status: "new", reason: "", values, clean };
    if (other) {
      const o = (t && other.byTax.get(t)) || (flat && other.byName.get(flat));
      if (o) base.otherSide = { code: o.code, name: o.name };
    }
    const taxDiffers = (party: ExistingParty) => {
      const saved = taxKey(party.taxId);
      return Boolean(t && saved && saved !== t && !damagedNumber("trn", party.taxId));
    };
    const keepTax = `Same keeps the saved ${taxLabel}.`;
    const exists = (party: ExistingParty, by: MatchBy, why: string): RowCheck => {
      if (taxDiffers(party)) return confirm(party, by, `${why} ${party.code} ${party.name} is already in the books, but its ${taxLabel} is different. ${keepTax}`);
      const fillValues = contactFill(party, values, ctx.side, clean.taxId);
      const fill = FILL_FIELDS.filter((f) => fillValues[f]);
      const fieldNames = fill.map((f) => {
        const name = f === "trn" ? taxLabel : fieldLabel(f, ctx.side).toLowerCase();
        const saved = f === "trn" ? party.taxId : party.contact[f];
        return damagedNumber(f, saved) ? `${name} (saved ${saved} was damaged by Excel)` : `empty ${name}`;
      });
      return {
        ...base,
        status: fill.length ? "fill" : "skip",
        match: { id: party.id, code: party.code, name: party.name, by },
        fill,
        fillValues,
        reason: fill.length
          ? `${why} ${party.code} ${party.name} is already in the books. Its ${fieldNames.join(", ")} will be filled.`
          : `${why} ${party.code} ${party.name} is already in the books with these details. Not added.`,
      };
    };
    const confirm = (party: ExistingParty, by: MatchBy, why: string, score?: number): RowCheck => ({
      ...base,
      status: "confirm",
      match: { id: party.id, code: party.code, name: party.name, by, ...(score ? { score } : {}) },
      fill: missingContact(party, values, ctx.side, clean.taxId),
      fillValues: contactFill(party, values, ctx.side, clean.taxId),
      reason: by !== "code" && by !== "name" && taxDiffers(party) ? `${why} Its ${taxLabel} is different. ${keepTax}` : why,
    });

    const byTax = t ? idx.byTax.get(t) : undefined;
    if (byTax) { out.push(exists(byTax, "tax", `Same ${taxLabel}:`)); return; }
    const byCode = c ? idx.byCode.get(c) : undefined;
    if (byCode) {
      const key = cleanPartyName(byCode.name).replace(/ /g, "");
      const score = nameSimilarity(flat, key);
      if (score >= SIMILAR_NAME) { out.push(exists(byCode, "code", "Same code:")); return; }
      out.push(confirm(byCode, "code", `Code ${byCode.code} is already used by ${byCode.name}. Choose Same if it is that ${noun}; Different adds it with the next code.${taxDiffers(byCode) ? ` Its ${taxLabel} is different. ${keepTax}` : ""}`));
      return;
    }
    const byName = flat ? idx.byName.get(flat) : undefined;
    if (byName) {
      if (taxDiffers(byName)) {
        out.push(confirm(byName, "name", `Same name as ${byName.code} ${byName.name}, but its ${taxLabel} is different. ${keepTax}`));
        return;
      }
      out.push(exists(byName, "name", "Same name:"));
      return;
    }
    const alike = mostAlike(idx, flat);
    if (alike) {
      out.push(confirm(alike.party, "similar", `Spelling is ${pct(alike.score)} like ${alike.party.code} ${alike.party.name}.`, alike.score));
      return;
    }
    const sameContact = contactMatch(idx, values);
    if (sameContact) {
      out.push(confirm(sameContact.party, "contact", `Same ${sameContact.what} as ${sameContact.party.code} ${sameContact.party.name}.`));
      return;
    }
    out.push({
      ...base,
      reason: `Added as a new ${noun}.${base.otherSide ? ` It is also your ${ctx.side === "customer" ? "supplier" : "customer"} ${base.otherSide.code}.` : ""}`,
    });
  });
  return out;
}

export function countRows(checks: RowCheck[]): Record<RowStatus, number> {
  const counts: Record<RowStatus, number> = { new: 0, fill: 0, skip: 0, confirm: 0, problem: 0, repeated: 0 };
  for (const c of checks) counts[c.status]++;
  return counts;
}
