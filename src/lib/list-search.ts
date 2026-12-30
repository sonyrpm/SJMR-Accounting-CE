/** Split a list search into words. Each word must match. Cap the count so a paste cannot build a huge query. */
export function searchTerms(q: string) {
  return String(q || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);
}

/** ILIKE pattern with % and _ treated as text, not wildcards. */
export function likePattern(term: string) {
  return `%${String(term || "").replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

/** AND of word groups. Each word may match any allowlisted column. Column text is code, never user input. */
export function ilikeAnd(terms: string[], columns: string[]) {
  const params: string[] = [];
  const groups = terms.map((term) => {
    const pattern = likePattern(term);
    const parts = columns.map((column) => {
      params.push(pattern);
      return `${column} ilike $${params.length} escape '\\'`;
    });
    return `(${parts.join(" or ")})`;
  });
  return { clause: groups.join(" and "), params };
}

/*
 * Fix 941: the list screens search everything the reader knows about a document or a party: number, name, code, phone, e-mail,
 * city, address, emirate / state, tax number, contact person, notes, date and amount. Each word must match somewhere.
 */

/** 28/12/2026, 28-12-2026 or 28.12.2026 as the books keep it: 2026-12-28. Anything else is "". */
export function dateTerm(term: string) {
  const hit = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(String(term || "").trim());
  if (!hit) return "";
  const day = Number(hit[1]), month = Number(hit[2]);
  if (day < 1 || day > 31 || month < 1 || month > 12) return "";
  return `${hit[3]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** 1,050.00 as the number 1050. Anything that is not a plain amount is NaN. */
export function amountTerm(term: string) {
  const plain = String(term || "").trim().replace(/,(?=\d{3}(\D|$))/g, "");
  return /^-?\d{1,13}(\.\d+)?$/.test(plain) ? Number(plain) : NaN;
}

/** The digits of a typed phone number without the leading zeros, so 050 123 4567 also finds +971 50 123 4567. Too short = "". */
export function phoneTerm(text: string) {
  const typed = String(text || "").trim();
  if (!/^\+?[\d\s().-]+$/.test(typed) || dateTerm(typed)) return "";
  const digits = typed.replace(/\D/g, "").replace(/^0+/, "");
  return digits.length >= 7 ? digits : "";
}

export type PartyKind = "customer" | "supplier";

// Read through to_jsonb, so books made before a column was added are searched as well.
const PARTY_COLUMNS: Record<PartyKind, { table: string; text: string[]; phones: string[] }> = {
  customer: { table: "customers", text: ["name", "name_ar", "customer_code", "email", "city", "address", "trn", "pincode"], phones: ["phone1", "phone2", "fax", "whatsapp_number"] },
  supplier: { table: "suppliers", text: ["name", "supplier_code", "email", "city", "address", "trn"], phones: ["phone", "phone2", "mobile"] },
};

/** The name of the party's emirate or state. */
const placeSql = (alias: string) => `(select ps.name from places_of_supply ps where ps.id = to_jsonb(${alias})->>'place_of_supply_id')`;

/** What the select list adds while a search is on, for foundInParty(). */
export function partyFoundSql(alias: string) {
  return `to_jsonb(${alias}) as found_party, ${placeSql(alias)} as found_place`;
}

export type ListSearchSpec = {
  /** SQL text of the document itself. Code, never user input. */
  text: string[];
  dates?: string[];
  amounts?: string[];
  party: { kind: PartyKind; id: string };
  /** More conditions for one word; the parameter holds its ILIKE pattern. */
  more?: (param: string) => string;
};

/** The WHERE text of a list search. The parameters start after `used` parameters the query already has. */
export function listSearchSql(query: string, spec: ListSearchSpec, used = 0) {
  const params: unknown[] = [];
  const add = (value: unknown) => { params.push(value); return `$${used + params.length}`; };
  const cols = PARTY_COLUMNS[spec.party.kind];
  const all = [...cols.text, ...cols.phones].map((name) => `to_jsonb(sp)->>'${name}'`).join(", ");
  // the party details are kept as {"contact_person":"..."}: the names of the fields are taken out, their values stay
  const details = `regexp_replace(coalesce(to_jsonb(sp)->>'party_details', ''), '"[a-z_0-9]+"\\s*:', ' ', 'g')`;
  const partyText = `concat_ws(chr(10), ${all}, ${details}, ${placeSql("sp")})`;
  const digits = `regexp_replace(concat_ws('|', ${cols.phones.map((name) => `to_jsonb(sp)->>'${name}'`).join(", ")}), '[^0-9|]', '', 'g')`;
  // one pass over the parties for each word, not one for each document
  const inParty = (condition: string) => `${spec.party.id} in (select sp.id from ${cols.table} sp where ${condition})`;
  const words = searchTerms(query).map((term) => {
    const like = add(likePattern(term));
    const hits = [...spec.text, ...(spec.dates || []).map((column) => `${column}::text`), ...(spec.amounts || []).map((column) => `${column}::text`)]
      .map((column) => `coalesce(${column}, '') ilike ${like} escape '\\'`);
    const phone = phoneTerm(term);
    hits.push(inParty(`${partyText} ilike ${like} escape '\\'${phone ? ` or ${digits} like ${add(`%${phone}%`)}` : ""}`));
    if (spec.more) hits.push(spec.more(like));
    const date = dateTerm(term);
    if (date && spec.dates?.length) { const day = add(date); hits.push(...spec.dates.map((column) => `left(${column}::text, 10) = ${day}`)); }
    const amount = amountTerm(term);
    if (Number.isFinite(amount) && spec.amounts?.length) { const sum = add(amount); hits.push(...spec.amounts.map((column) => `abs(${column} - ${sum}) < 0.01`)); }
    return `(${hits.join(" or ")})`;
  });
  let clause = words.join(" and ");
  // a phone number typed with spaces is one number, not several words
  const whole = words.length > 1 ? phoneTerm(query) : "";
  if (whole) clause = `((${clause}) or ${inParty(`${digits} like ${add(`%${whole}%`)}`)})`;
  return { clause, params };
}

/** A field of a row with its name, so the list can say where a word was found: ["City", "Dubai"]. */
export type FoundField = [label: string, value: string];

const DETAIL_LABELS: Array<[string, string]> = [
  ["contact_person", "Contact person"], ["legal_name", "Legal name"], ["address_line2", "Area"], ["building_number", "Building"], ["subdivision", "Emirate / state"],
  ["po_box", "PO Box"], ["postal_code", "Postal code"], ["tin", "TIN"], ["registration_number", "Registration no."], ["electronic_address", "E-invoice address"],
];

/** Every searchable field of a customer or vendor that is filled. `row` is the saved row; notes only where the party itself is listed. */
export function partyFields(row: object | null | undefined, place = "", withNotes = false): FoundField[] {
  const r = (row || {}) as Record<string, unknown>;
  let details: Record<string, unknown> = {};
  try { details = typeof r.party_details === "string" ? JSON.parse(r.party_details) || {} : (r.party_details as Record<string, unknown>) || {}; } catch { /* not readable: no details */ }
  const fields: Array<[string, unknown]> = [
    ["Name", r.name], ["Arabic name", r.name_ar], ["Code", r.customer_code ?? r.supplier_code],
    ["Phone", r.phone1 ?? r.phone], ["Phone 2", r.phone2], ["Mobile", r.mobile], ["Fax", r.fax], ["WhatsApp", r.whatsapp_number],
    ["E-mail", r.email], ["City", r.city], ["Address", r.address], ["Emirate / state", place], ["Tax number", r.trn], ["PIN code", r.pincode],
    ...DETAIL_LABELS.map(([key, label]): [string, unknown] => [label, details[key]]),
    ...(withNotes ? [["Notes", r.notes] as [string, unknown]] : []),
  ];
  return fields.filter(([, value]) => typeof value === "string" && value.trim()).map(([label, value]) => [label, String(value).trim()]);
}

/** Joined for a list that is searched in the window. */
export const fieldsText = (fields: FoundField[]) => fields.map(([, value]) => value).join(" | ");

const digitsOf = (text: string) => String(text || "").replace(/\D/g, "");

/** Does this word stand in this text? A typed phone number is compared by its digits. */
export function termInText(term: string, text: string) {
  if (String(text || "").toLowerCase().includes(term.toLowerCase())) return true;
  const phone = phoneTerm(term);
  // spaces, dashes and brackets inside a number are ignored; other fields stay apart
  return Boolean(phone) && String(text || "").split(/[^\d\s().+-]+/).some((part) => digitsOf(part).includes(phone));
}

/** Only the fields that hold one of the typed words: what a list row needs to say why it is there. */
export function foundFields(query: string, fields: FoundField[]): FoundField[] {
  const terms = searchTerms(query);
  const whole = phoneTerm(query);
  return fields.filter(([, value]) => terms.some((term) => termInText(term, value)) || (whole && termInText(query, value)));
}

/** The same from a row read with partyFoundSql(), plus fields of the document itself. */
export function foundInRow(query: string, row: Record<string, unknown>, extra: Array<[string, unknown]> = []): FoundField[] {
  if (!searchTerms(query).length) return [];
  const own = extra.filter(([, value]) => value != null && value !== "").map(([label, value]): FoundField => [label, String(value)]);
  return foundFields(query, [...own, ...partyFields(row.found_party as object | null, String(row.found_place || ""))]);
}

const clip = (value: string, term: string) => {
  const text = value.replace(/\s+/g, " ");
  if (text.length <= 60) return text;
  const at = Math.max(0, text.toLowerCase().indexOf(term.toLowerCase()) - 20);
  return `${at ? "…" : ""}${text.slice(at, at + 56).trim()}${at + 56 < text.length ? "…" : ""}`;
};

/** "City: Dubai" for each typed word that is not in the columns on the screen. Empty when everything typed can be seen. */
export function foundNote(query: string, visibleText: string, fields: FoundField[] | undefined): string {
  if (!fields?.length) return "";
  const notes = new Map<string, string>();
  const words = phoneTerm(query) && searchTerms(query).length > 1 ? [query.trim()] : searchTerms(query);
  for (const term of words) {
    if (termInText(term, visibleText)) continue;
    const field = fields.find(([, value]) => termInText(term, value));
    if (field && !notes.has(field[0])) notes.set(field[0], clip(field[1], term));
  }
  return [...notes].map(([label, value]) => `${label}: ${value}`).join(" · ");
}

/** The item lines of a document list. Code, never user input. */
export type ListLines = { table: "invoice_items" | "purchase_items"; owner: "invoice_id" | "purchase_id" };

/** A word may also stand in the lines: what was typed, the extra text, the item's name or code. */
export function lineSearch({ table, owner }: ListLines, id: string) {
  return (word: string) => `${id} in (
          select li.${owner} from ${table} li
          left join items it on it.id = li.item_id
          where li.description ilike ${word} escape '\\'
            or coalesce(li.extra_desc, '') ilike ${word} escape '\\'
            or coalesce(it.name, '') ilike ${word} escape '\\'
            or coalesce(it.code, '') ilike ${word} escape '\\')`;
}

/** Which items of the shown documents hold a typed word, so the list can say "Item: FILTER YARN". At most three a document. */
export async function foundLines(sql: { query: (text: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>> }, { table, owner }: ListLines, ids: string[], query: string) {
  const byId = new Map<string, FoundField[]>(), terms = searchTerms(query);
  if (!ids.length || !terms.length) return byId;
  const rows = await sql.query(
    `select li.${owner} as owner_id, li.description, li.extra_desc, it.name, it.code from ${table} li
     left join items it on it.id = li.item_id
     where li.${owner} = any($1::text[]) and concat_ws(' ', li.description, li.extra_desc, it.name, it.code) ilike any($2::text[])
     order by li.id`,
    [ids, terms.map(likePattern)],
  ).catch(() => []); // only the note under the name is missing then
  for (const row of rows) {
    const list = byId.get(String(row.owner_id)) || [];
    const text = [...new Set([row.description, row.name, row.code, row.extra_desc].map((part) => String(part ?? "").trim()).filter(Boolean))].join(" · ");
    if (list.length < 3) byId.set(String(row.owner_id), [...list, ["Item", text]]);
  }
  return byId;
}
