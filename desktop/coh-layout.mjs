// Fix 666: COH Excel layout of one company = the columns of the Cash & Bank sheet and the PDC sheet,
// the text of the description and discount lines, and the company's own custom text fields.
// Pure rules (no files, no database): the Settings screen, the send in the program window and the main PC all use this file.
// An empty layout means "exactly the old fixed columns", so a company that never opens the designer behaves as before.

/** @typedef {{head: string, source: string, text?: string, onDiscount?: boolean}} CohColumn */
/** @typedef {{key: string, name: string, text: string, ask: boolean}} CohField */
/** @typedef {{v: 1, match: "position"|"heading", cashStart: number, pdcStart: number, discount: "row"|"none", cash: CohColumn[], pdc: CohColumn[], pdcPay?: CohColumn[], text: {expense?: string, petty?: string, receipt: string, payment: string, discount: string}, fields: CohField[]}} CohLayout */

export const COH_MAX_COLUMNS = 40;
export const COH_MAX_FIELDS = 10;
export const COH_MAX_TEXT = 200;

/** Every value a column can show. `number` sources are written as numbers, the others as text. */
export const COH_SOURCES = [
  { id: "date", label: "Voucher date", group: "Voucher" },
  { id: "description", label: "Description (text below)", group: "Voucher" },
  { id: "voucher", label: "Voucher no (RV / PV)", group: "Voucher" },
  { id: "reference", label: "Reference", group: "Voucher" },
  { id: "kind", label: "Receipt or Payment (word)", group: "Voucher" },
  { id: "party", label: "Customer / vendor name", group: "Party" },
  { id: "partyVoucher", label: "Name and voucher no (name-PV-0001)", group: "Party" },
  { id: "partyCode", label: "Customer / vendor code", group: "Party" },
  { id: "invoices", label: "Invoice / bill numbers", group: "Party" },
  { id: "receipt", label: "Receipt amount", group: "Amount", number: true },
  { id: "payment", label: "Payment amount", group: "Amount", number: true },
  { id: "amount", label: "Cash moved (net of discount)", group: "Amount", number: true },
  { id: "gross", label: "Settled (cash + discount)", group: "Amount", number: true },
  { id: "discount", label: "Discount", group: "Amount", number: true },
  { id: "chequeNo", label: "Cheque no", group: "Cheque and account" },
  { id: "chequeDate", label: "Cheque date", group: "Cheque and account" },
  { id: "method", label: "Payment method", group: "Cheque and account" },
  { id: "account", label: "Cash / bank account", group: "Cheque and account" },
  { id: "user", label: "Sent by (user)", group: "Sending" },
  { id: "sentDate", label: "Date sent", group: "Sending" },
  { id: "sentTime", label: "Time sent", group: "Sending" },
  { id: "text", label: "Fixed text (type it)", group: "Other" },
  { id: "blank", label: "Leave empty", group: "Other" },
];

const SOURCE_IDS = new Set(COH_SOURCES.map(s => s.id));

/** Words usable inside a description / discount text and as {name}. */
export const PETTY_TOKENS = [
  { token: "person", label: "Person receiving the cash" },
  { token: "journal", label: "Handover journal number" },
  { token: "note", label: "Handover description" },
];
export const COH_TOKENS = [
  { token: "party", label: "Customer / vendor name" },
  { token: "partyCode", label: "Customer / vendor code" },
  { token: "voucher", label: "Voucher no" },
  { token: "reference", label: "Reference" },
  { token: "invoices", label: "Invoice numbers: INV-1, INV-2" },
  { token: "invoicesBracket", label: "(INV-1, INV-2), empty when none" },
  { token: "date", label: "Voucher date dd/mm/yyyy" },
  { token: "kind", label: "Receipt or Payment" },
  { token: "method", label: "Payment method" },
  { token: "account", label: "Cash / bank account" },
  { token: "chequeNo", label: "Cheque no" },
  { token: "chequeDate", label: "Cheque date dd/mm/yyyy" },
  { token: "chequeSuffix", label: "-Chq55-2026-09-21, empty when no cheque" },
  { token: "amount", label: "Cash moved" },
  { token: "gross", label: "Settled amount" },
  { token: "discount", label: "Discount" },
  { token: "user", label: "Sent by" },
  { token: "sentDate", label: "Date sent" },
  { token: "sentTime", label: "Time sent" },
];
export const EXPENSE_TOKENS = [
  { token: "expenseName", label: "Expense account names" },
  { token: "description", label: "Saved expense line descriptions or voucher note" },
  { token: "descriptionSuffix", label: "Hyphen and description, omitted when blank" },
  { token: "journal", label: "Expense voucher number" },
  { token: "note", label: "Saved expense voucher note" },
];
export const DEFAULT_EXPENSE_TEXT = "{expenseName}{descriptionSuffix} ({sentDate} {sentTime})";
const TOKEN_IDS = new Set(COH_TOKENS.map(t => t.token.toLowerCase()));

export const DEFAULT_CASH_COLUMNS = Object.freeze([
  { head: "Date", source: "date" },
  { head: "Description", source: "description" },
  { head: "Receipt", source: "receipt" },
  { head: "Payment", source: "payment" },
]);
export const DEFAULT_PDC_COLUMNS = Object.freeze([
  { head: "Cheque Date", source: "chequeDate" },
  { head: "Cheque No", source: "chequeNo" },
  { head: "Party", source: "party" },
  { head: "Amount", source: "amount" },
  { head: "", source: "blank" },
  { head: "Transaction Date", source: "date" },
]);
/** Fix 668: standard columns for payable cheques (cheques you give) when they have their own sheet. */
export const DEFAULT_PDC_PAY_COLUMNS = Object.freeze([
  { head: "Date", source: "date" },
  { head: "Chq Date", source: "chequeDate" },
  { head: "Chq No", source: "chequeNo" },
  { head: "Supplier Name", source: "partyVoucher" },
  { head: "Amount", source: "amount" },
  { head: "Remarks", source: "blank" },
]);
export const DEFAULT_TEXT = Object.freeze({
  expense: "",
  petty: "",
  receipt: "{party}:{voucher}{invoicesBracket}",
  payment: "{party}-{voucher}{chequeSuffix}",
  discount: "Discount-({reference})",
});

/** The layout that reproduces the old fixed behaviour exactly. */
export function defaultCohLayout() {
  return /** @type {CohLayout} */ ({
    v: 1, match: "position", cashStart: 1, pdcStart: 1, discount: "row",
    cash: DEFAULT_CASH_COLUMNS.map(c => ({ ...c })),
    pdc: DEFAULT_PDC_COLUMNS.map(c => ({ ...c })),
    text: { ...DEFAULT_TEXT },
    fields: [],
  });
}

/** @param {unknown} v @param {number} max @returns {string} */
const clean = (v, max) => Array.from(String(v ?? ""), ch => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch)).join("").replace(/\s+/g, " ").trim().slice(0, max);
const KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,23}$/;

/** A field name such as "Branch office" becomes the key BranchOffice. */
/** @param {unknown} name @returns {string} */
export function fieldKeyOf(name) {
  const words = String(name || "").replace(/[^A-Za-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
  let key = words.map(w => w[0].toUpperCase() + w.slice(1)).join("").slice(0, 24);
  if (key && !/^[A-Za-z]/.test(key)) key = `F${key}`.slice(0, 24);
  return key;
}

/** @param {string} text @param {Set<string>} fieldKeys @param {string} label @returns {string} */
function templateProblem(text, fieldKeys, label) {
  if (text.length > COH_MAX_TEXT) return `${label} is too long (most ${COH_MAX_TEXT} characters).`;
  for (const m of text.matchAll(/\{([^{}]*)\}/g)) {
    const name = m[1].trim().toLowerCase();
    if (!TOKEN_IDS.has(name) && !fieldKeys.has(name)) return `${label}: unknown word {${m[1]}}. Use the list under the box.`;
  }
  if (/[{}]/.test(text.replace(/\{[^{}]*\}/g, ""))) return `${label}: a { or } is not closed.`;
  return "";
}

/** @param {unknown} list @param {string} label @param {Set<string>} fieldKeys @param {"position"|"heading"} match @returns {{error: string, columns: CohColumn[]}} */
function normalizeColumns(list, label, fieldKeys, match) {
  if (!Array.isArray(list) || !list.length) return { error: `${label}: add at least one column.`, columns: [] };
  if (list.length > COH_MAX_COLUMNS) return { error: `${label}: most ${COH_MAX_COLUMNS} columns.`, columns: [] };
  /** @type {CohColumn[]} */
  const out = [];
  for (const raw of list) {
    const r = raw && typeof raw === "object" ? /** @type {Record<string, unknown>} */ (raw) : {};
    const source = String(r.source || "blank");
    const isField = /^field:/.test(source);
    if (!SOURCE_IDS.has(source) && !(isField && fieldKeys.has(source.slice(6).toLowerCase()))) return { error: `${label}: a column shows something that does not exist (${clean(source, 30)}).`, columns: [] };
    const col = /** @type {CohColumn} */ ({ head: clean(r.head, 60), source: isField ? `field:${source.slice(6)}` : source });
    if (source === "text") {
      col.text = clean(r.text, COH_MAX_TEXT);
      if (!col.text) return { error: `${label}: type the fixed text of the column "${col.head || "(no heading)"}".`, columns: [] };
    }
    if (r.onDiscount === true) col.onDiscount = true;
    out.push(col);
  }
  if (!out.some(c => c.source !== "blank")) return { error: `${label}: every column is empty.`, columns: [] };
  if (match === "heading") {
    const seen = new Set();
    for (const c of out) {
      if (c.source === "blank") continue;
      if (!c.head) return { error: `${label}: every column needs a heading when columns are matched by heading name.`, columns: [] };
      const h = c.head.toLowerCase();
      if (seen.has(h)) return { error: `${label}: the heading "${c.head}" is used twice.`, columns: [] };
      seen.add(h);
    }
  }
  return { error: "", columns: out };
}

/**
 * Check a saved layout. Empty / null = no layout (old behaviour).
 * @param {unknown} input JSON text or object
 * @returns {{ok: true, layout: CohLayout | null} | {ok: false, error: string}}
 */
export function normalizeCohLayout(input) {
  if (input == null || (typeof input === "string" && !input.trim())) return { ok: true, layout: null };
  let raw = input;
  if (typeof input === "string") {
    if (input.length > 60000) return { ok: false, error: "The COH layout is too large." };
    try { raw = JSON.parse(input); } catch { return { ok: false, error: "The COH layout could not be read." }; }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "The COH layout could not be read." };
  const r = /** @type {Record<string, any>} */ (raw);
  if (r.v !== 1) return { ok: false, error: "The COH layout has an unknown version." };
  const match = r.match === "heading" ? "heading" : "position";
  const discount = r.discount === "none" ? "none" : "row";
  const start = (/** @type {unknown} */ v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 1 && n <= 50 ? n : 1; };
  const fieldList = Array.isArray(r.fields) ? r.fields : [];
  if (fieldList.length > COH_MAX_FIELDS) return { ok: false, error: `Most ${COH_MAX_FIELDS} custom text fields.` };
  /** @type {CohField[]} */
  const fields = [];
  const keys = new Set();
  for (const f of fieldList) {
    const name = clean(f?.name, 40);
    if (!name) return { ok: false, error: "Each custom text field needs a name." };
    const key = fieldKeyOf(f?.key && KEY_RE.test(String(f.key)) ? String(f.key) : name);
    if (!KEY_RE.test(key)) return { ok: false, error: `The custom text field "${name}" needs a name that starts with a letter.` };
    if (TOKEN_IDS.has(key.toLowerCase()) || SOURCE_IDS.has(key)) return { ok: false, error: `The name "${name}" is already used for a built-in item. Choose another name.` };
    if (keys.has(key.toLowerCase())) return { ok: false, error: `The custom text field "${name}" is used twice.` };
    keys.add(key.toLowerCase());
    fields.push({ key, name, text: clean(f?.text, COH_MAX_TEXT), ask: f?.ask === true });
  }
  const text = { expense: clean(r.text?.expense ?? "", COH_MAX_TEXT + 1), petty: clean(r.text?.petty ?? "", COH_MAX_TEXT + 1), receipt: clean(r.text?.receipt ?? DEFAULT_TEXT.receipt, COH_MAX_TEXT + 1), payment: clean(r.text?.payment ?? DEFAULT_TEXT.payment, COH_MAX_TEXT + 1), discount: clean(r.text?.discount ?? DEFAULT_TEXT.discount, COH_MAX_TEXT + 1) };
  for (const [k, label] of [["receipt", "Receipt description"], ["payment", "Payment description"], ["discount", "Discount description"]]) {
    const problem = templateProblem(text[/** @type {"receipt"|"payment"|"discount"} */ (k)], keys, label);
    if (problem) return { ok: false, error: problem };
  }
  const pettyProblem = templateProblem(text.petty, new Set([...keys,...PETTY_TOKENS.map(t=>t.token)]), "Petty cash description");
  if (pettyProblem) return { ok: false, error: pettyProblem };
  const expenseProblem = templateProblem(text.expense, new Set([...keys, ...EXPENSE_TOKENS.map(t => t.token.toLowerCase())]), "Expense entry description");
  if (expenseProblem) return { ok: false, error: expenseProblem };
  const cash = normalizeColumns(r.cash, "Cash & Bank columns", keys, match);
  if (cash.error) return { ok: false, error: cash.error };
  const pdc = normalizeColumns(r.pdc, "PDC columns", keys, match);
  if (pdc.error) return { ok: false, error: pdc.error };
  const count = (/** @type {CohColumn[]} */ list, /** @type {string} */ id) => list.filter(c => c.source === id).length;
  // Net cash (Receipt minus Payment) must stay exact, so both amount columns are always present, once each.
  for (const id of ["receipt", "payment"]) {
    if (count(cash.columns, id) !== 1) return { ok: false, error: `Cash & Bank columns: keep exactly one "${id === "receipt" ? "Receipt amount" : "Payment amount"}" column.` };
  }
  if (count(pdc.columns, "amount") !== 1) return { ok: false, error: 'PDC columns: keep exactly one "Cash moved (net of discount)" column for the cheque amount.' };
  // Fix 668: payable cheques (vendor payments by PDC) may have their own columns; absent = they use the PDC columns above.
  /** @type {CohColumn[] | undefined} */
  let pdcPay;
  if (Array.isArray(r.pdcPay) && r.pdcPay.length) {
    const pay = normalizeColumns(r.pdcPay, "PDC payable columns", keys, match);
    if (pay.error) return { ok: false, error: pay.error };
    if (count(pay.columns, "amount") !== 1) return { ok: false, error: 'PDC payable columns: keep exactly one "Cash moved (net of discount)" column for the cheque amount.' };
    pdcPay = pay.columns;
  }
  return { ok: true, layout: { v: 1, match, cashStart: start(r.cashStart), pdcStart: start(r.pdcStart), discount, cash: cash.columns, pdc: pdc.columns, ...(pdcPay ? { pdcPay } : {}), text, fields } };
}

/** A saved layout that is the same as the default is stored as empty. */
/** @param {CohLayout | null | undefined} layout @returns {boolean} */
export function isDefaultLayout(layout) {
  if (!layout) return true;
  return JSON.stringify(canonical(layout)) === JSON.stringify(canonical(defaultCohLayout()));
}
/** @param {CohLayout} l */
function canonical(l) {
  const col = (/** @type {CohColumn} */ c) => [c.head, c.source, c.text || "", c.onDiscount === true];
  return [l.match, l.cashStart, l.pdcStart, l.discount, l.cash.map(col), l.pdc.map(col), l.pdcPay ? l.pdcPay.map(col) : null, l.text.expense || "", l.text.petty || "", l.text.receipt, l.text.payment, l.text.discount, l.fields.map((/** @type {CohField} */ f) => [f.key, f.name, f.text, f.ask])];
}

/** The text to store in settings.coh_layout (empty string when there is nothing special). */
/** @param {CohLayout | null | undefined} layout @returns {string} */
export function cohLayoutToText(layout) {
  return !layout || isDefaultLayout(layout) ? "" : JSON.stringify(layout);
}

/** dd/mm/yyyy from yyyy-mm-dd; anything else is passed through. */
/** @param {unknown} s @returns {string} */
export function cohDate(s) {
  const t = String(s || "").trim();
  const m = t.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : t;
}

/** @param {number} n @returns {string} */
const money = n => (Number.isFinite(n) ? n.toFixed(2) : "");
/** @param {number} n @returns {string} */
const two = n => String(n).padStart(2, "0");

/**
 * Facts of one voucher, as the send gives them.
 * @typedef {{expense?: boolean, expenseName?: string, expenseDescription?: string, sentDate?: string, sentTime?: string, petty?: boolean, pettyReturn?: boolean, person?: string, journal?: string, note?: string, kind?: string, pdc?: boolean, date?: string, chequeDate?: string, chequeNo?: string, partyName?: string, partyCode?: string, voucherNo?: string, reference?: string, invoiceNos?: string[], method?: string, account?: string, user?: string, amount?: number|string, discount?: number|string, settlementAmount?: number|string, fieldValues?: Record<string,string>, now?: Date}} CohFacts
 */

/** @param {CohFacts} f @param {CohLayout} layout */
function tokenValues(f, layout) {
  const kind = f.kind === "payment" ? "payment" : "receipt";
  const amount = Number(f.amount) || 0;
  const discount = Number(f.discount) || 0;
  const gross = f.settlementAmount != null && Number.isFinite(Number(f.settlementAmount)) ? Number(f.settlementAmount) : amount + discount;
  const seen = new Set();
  const docs = [];
  for (const raw of f.invoiceNos || []) { const no = String(raw || "").trim(); if (no && !seen.has(no)) { seen.add(no); docs.push(no); } }
  const no = String(f.chequeNo || "").trim();
  const dt = String(f.chequeDate || "").trim();
  const now = f.now instanceof Date ? f.now : new Date();
  const voucher = String(f.voucherNo || "").trim();
  /** @type {Record<string,string>} */
  const v = {
    party: String(f.partyName || "").trim(), partyCode: String(f.partyCode || "").trim(), voucher,
    reference: String(f.reference || f.voucherNo || "").trim(),
    invoices: docs.join(", "), invoicesbracket: docs.length ? `(${docs.join(", ")})` : "",
    date: cohDate(f.date), kind: kind === "payment" ? "Payment" : "Receipt", method: String(f.method || "").trim(), account: String(f.account || "").trim(),
    chequeno: no, chequedate: cohDate(dt), chequesuffix: no || dt ? `-Chq${no || "-"}-${dt}` : "",
    amount: money(amount), gross: money(gross), discount: money(discount),
    user: String(f.user || "").trim(),
    sentdate: f.expense && f.sentDate || `${two(now.getDate())}/${two(now.getMonth() + 1)}/${now.getFullYear()}`,
    senttime: f.expense && f.sentTime || `${two(now.getHours())}:${two(now.getMinutes())}`,
  };
  for (const fd of layout.fields) {
    const given = f.fieldValues && Object.prototype.hasOwnProperty.call(f.fieldValues, fd.key) ? f.fieldValues[fd.key] : undefined;
    v[fd.key.toLowerCase()] = clean(given != null && fd.ask ? given : fd.text, COH_MAX_TEXT);
  }
  return { v, kind, amount, discount, gross, no, dt };
}

/** Fill the {words} of a text. Unknown words give nothing. */
/** @param {string} template @param {Record<string,string>} values @returns {string} */
export function renderCohText(template, values) {
  return String(template || "").replace(/\{([^{}]*)\}/g, (_m, name) => values[String(name).trim().toLowerCase()] ?? "").replace(/\s+/g, " ").trim();
}

/**
 * Rows for one send. Each cell: c = column position (1 = first column of the layout, already moved for the worksheet start column),
 * h = heading to look up in the Excel table (only when columns are matched by heading), v = text or n = number.
 * @param {CohLayout} layout @param {CohFacts} facts @param {"worksheet"|"table"} [targetType]
 */
export function buildCohRows(layout, facts, targetType = "worksheet") {
  const t = tokenValues(facts, layout);
  const pdc = facts.pdc === true;
  const columns = pdc ? (t.kind === "payment" && layout.pdcPay ? layout.pdcPay : layout.pdc) : layout.cash;
  const startShift = targetType === "worksheet" ? (pdc ? layout.pdcStart : layout.cashStart) - 1 : 0;
  const byHeading = targetType === "table" && layout.match === "heading";
  const pettyReturn = facts.petty === true && facts.pettyReturn === true && t.kind === "receipt" && !pdc;
  const petty = facts.petty === true && !pdc && (t.kind === "payment" || pettyReturn);
  const expense = facts.expense === true && !pdc && t.kind === "payment";
  const pettyTemplate = petty ? layout.text.petty : "";
  let descTemplate = expense ? layout.text.expense || DEFAULT_EXPENSE_TEXT : pettyTemplate || (t.kind === "payment" || pettyReturn ? layout.text.payment : layout.text.receipt);
  if (pettyReturn && descTemplate === DEFAULT_TEXT.payment && !t.v.voucher && !t.v.chequesuffix) descTemplate = "{party}";
  const words = expense ? {
    ...t.v, kind: "Expense", journal: facts.journal || t.v.voucher, note: facts.note || "",
    expensename: facts.expenseName || "Expense", description: facts.expenseDescription || "",
    descriptionsuffix: facts.expenseDescription ? `-${facts.expenseDescription}` : "",
  } : pettyTemplate ? {
    ...t.v, kind: "Petty cash", person: facts.person || "", journal: facts.journal || "", note: facts.note || "",
  } : pettyReturn ? { ...t.v, kind: "Payment" } : t.v;
  const description = renderCohText(descTemplate, words);
  const mainDescription = pettyReturn ? ["Returned", description].filter(Boolean).join(" - ") : expense ? description.slice(0, 32767) : description;
  /** @param {CohColumn} col @param {number} index @param {"main"|"discount"} row @returns {{c: number, h?: string, v?: string, n?: number} | null} */
  const cellOf = (col, index, row) => {
    /** @type {{c: number, h?: string, v?: string, n?: number} | null} */
    let cell = null;
    const at = { c: index + 1 + startShift, ...(byHeading ? { h: col.head } : {}) };
    const s = col.source;
    const text = (/** @type {unknown} */ value) => { const x = String(value ?? ""); return x ? { ...at, v: x } : null; };
    const num = (/** @type {number} */ value) => (Number.isFinite(value) && value !== 0 ? { ...at, n: value } : null);
    if (s === "blank") return null;
    if (row === "discount") {
      if (s === "description") return text(renderCohText(layout.text.discount, t.v));
      if (s === "receipt") return t.kind === "payment" ? num(t.discount) : null;
      if (s === "payment") return t.kind === "receipt" ? num(t.discount) : null;
      if (!col.onDiscount) return null;
    }
    switch (s) {
      case "date": cell = text(t.v.date); break;
      case "description": cell = text(mainDescription); break;
      case "voucher": cell = text(t.v.voucher); break;
      case "reference": cell = text(t.v.reference); break;
      case "kind": cell = text(expense ? "Expense" : pettyReturn ? "Petty cash returned" : t.v.kind); break;
      case "party": cell = text(t.v.party); break;
      case "partyCode": cell = text(t.v.partycode); break;
      case "partyVoucher": cell = text([t.v.party, t.v.voucher].filter(Boolean).join("-")); break;
      case "invoices": cell = text(t.v.invoices); break;
      case "chequeNo": cell = text(t.v.chequeno); break;
      case "chequeDate": cell = text(t.v.chequedate || t.v.date); break;
      case "method": cell = text(t.v.method); break;
      case "account": cell = text(t.v.account); break;
      case "user": cell = text(t.v.user); break;
      case "sentDate": cell = text(t.v.sentdate); break;
      case "sentTime": cell = text(t.v.senttime); break;
      case "text": cell = text(clean(col.text, COH_MAX_TEXT)); break;
      case "receipt": cell = t.kind === "receipt" ? num(layout.discount === "row" ? t.gross : t.amount) : null; break;
      case "payment": cell = t.kind === "payment" ? num(layout.discount === "row" ? t.gross : t.amount) : null; break;
      case "amount": cell = num(t.amount); break;
      case "gross": cell = num(t.gross); break;
      case "discount": cell = num(t.discount); break;
      default:
        if (s.startsWith("field:")) cell = text(t.v[s.slice(6).toLowerCase()] || "");
    }
    return cell;
  };
  /** @param {"main"|"discount"} row */
  const build = row => /** @type {{c: number, h?: string, v?: string, n?: number}[]} */ (columns.map((col, i) => cellOf(col, i, row)).filter(Boolean));
  if (pdc) return [build("main")];
  const rows = [build("main")];
  if (layout.discount === "row" && t.discount > 0) rows.push(build("discount"));
  return rows;
}

/** Columns (1-based, already moved) that tell where the last used row of a plain worksheet is. */
/** @param {CohLayout} layout @param {boolean} pdc @param {string} targetType @param {string} [kind] @returns {number[]} */
export function cohScanColumns(layout, pdc, targetType, kind = "receipt") {
  const columns = pdc ? (kind === "payment" && layout.pdcPay ? layout.pdcPay : layout.pdc) : layout.cash;
  const shift = targetType === "worksheet" ? (pdc ? layout.pdcStart : layout.cashStart) - 1 : 0;
  return columns.map((_c, i) => i + 1 + shift);
}

/** Custom text fields that ask for a value at every send. */
/** @param {CohLayout | null | undefined} layout @returns {CohField[]} */
export function askedFields(layout) {
  return layout ? layout.fields.filter(f => f.ask) : [];
}

/** A few sample vouchers for the Settings preview. */
export function cohExampleFacts() {
  const base = { partyName: "Al Noor Trading", partyCode: "CA120", voucherNo: "RV-0078", reference: "RV-0078", invoiceNos: ["INV-1051", "INV-1044"], date: "2026-10-17", method: "Bank transfer", account: "Main cash", user: "admin", amount: 3400, discount: 12.5, settlementAmount: 3412.5, now: new Date(2026, 9, 17, 9, 30) };
  return {
    receipt: /** @type {CohFacts} */ ({ ...base, kind: "receipt" }),
    expense: /** @type {CohFacts} */ ({ ...base, kind: "payment", expense: true, expenseName: "Office Supplies", expenseDescription: "Printer paper", journal: "JV-0049", voucherNo: "JV-0049", note: "Office expenses", partyName: "Expense entry", partyCode: "", reference: "EXP-12", invoiceNos: [], method: "", account: "1001", amount: 250, settlementAmount: 250, discount: 0, sentDate: "18/12/2026", sentTime: "14:30" }),
    petty: /** @type {CohFacts} */ ({ ...base, kind:"payment", petty:true, person:"Ahmed", journal:"JV-0048", note:"Site expenses", partyName:"Petty cash - Ahmed", partyCode:"", voucherNo:"", reference:"", invoiceNos:[], method:"CASH", account:"1001", amount:500, settlementAmount:500, discount:0 }),
    payment: /** @type {CohFacts} */ ({ ...base, kind: "payment", partyName: "Delta Supplies", partyCode: "SV044", voucherNo: "PV-0042", reference: "PV-0042", invoiceNos: [], chequeNo: "000123", chequeDate: "2026-10-20", method: "Cheque", amount: 1250, discount: 0, settlementAmount: 1250 }),
    pdcPay: /** @type {CohFacts} */ ({ ...base, kind: "payment", pdc: true, partyName: "Delta Supplies", partyCode: "SV044", voucherNo: "PV-0043", reference: "PV-0043", invoiceNos: [], chequeNo: "000456", chequeDate: "2026-11-10", method: "PDC", amount: 3315, discount: 0, settlementAmount: 3315 }),
    pdc: /** @type {CohFacts} */ ({ ...base, kind: "receipt", pdc: true, chequeNo: "000987", chequeDate: "2026-11-01", method: "PDC", amount: 5000, discount: 0, settlementAmount: 5000 }),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Fix 667: COH send options of one company (preview before sending, a different sheet or table for one cash / bank
// account, how many recovery copies of the workbook are kept). Stored in settings.coh_options as JSON text.

/** @typedef {{account: string, list: "cash"|"pdc", sheet: string, table: string}} CohRoute */
/** @typedef {{v: 1, preview: boolean, keep: number, routes: CohRoute[], intoOpen?: boolean}} CohOptions */

export const COH_MAX_ROUTES = 30;
export const COH_KEEP_DEFAULT = 10;
export const COH_KEEP_MIN = 3;
export const COH_KEEP_MAX = 50;

/** @param {unknown} value @param {number} max @returns {string} */
function plain(value, max) {
  return clean(value, max);
}

/**
 * Check saved options. Empty / null = no options (old behaviour: no preview, ten recovery copies, no extra routes).
 * @param {unknown} input JSON text or object
 * @returns {{ok: true, options: CohOptions | null} | {ok: false, error: string}}
 */
export function normalizeCohOptions(input) {
  if (input == null || (typeof input === "string" && !input.trim())) return { ok: true, options: null };
  let raw = input;
  if (typeof input === "string") {
    if (input.length > 20000) return { ok: false, error: "The COH send options are too large." };
    try { raw = JSON.parse(input); } catch { return { ok: false, error: "The COH send options could not be read." }; }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "The COH send options could not be read." };
  const r = /** @type {Record<string, any>} */ (raw);
  if (r.v !== 1) return { ok: false, error: "The COH send options have an unknown version." };
  const keepNumber = Math.round(Number(r.keep));
  const keep = Number.isFinite(keepNumber) ? keepNumber : COH_KEEP_DEFAULT;
  if (keep < COH_KEEP_MIN || keep > COH_KEEP_MAX) return { ok: false, error: `Keep between ${COH_KEEP_MIN} and ${COH_KEEP_MAX} recovery copies of the workbook.` };
  const routeList = Array.isArray(r.routes) ? r.routes : [];
  if (routeList.length > COH_MAX_ROUTES) return { ok: false, error: `Most ${COH_MAX_ROUTES} account routes.` };
  /** @type {CohRoute[]} */
  const routes = [];
  const seen = new Set();
  for (const item of routeList) {
    const account = plain(item?.account, 80);
    const list = item?.list === "pdc" ? "pdc" : "cash";
    const sheet = plain(item?.sheet, 80);
    const table = plain(item?.table, 80);
    if (!account) return { ok: false, error: "Each account route needs the name of a cash or bank account." };
    if (!sheet) return { ok: false, error: `Account route "${account}": enter the sheet name.` };
    const id = `${list}:${account.toLowerCase()}`;
    if (seen.has(id)) return { ok: false, error: `The account "${account}" has two routes for the ${list === "pdc" ? "PDC" : "Cash & Bank"} list.` };
    seen.add(id);
    routes.push({ account, list, sheet, table });
  }
  // Fix 669: write into the workbook while it is open in Excel (default off).
  return { ok: true, options: r.intoOpen === true ? { v: 1, preview: r.preview === true, keep, routes, intoOpen: true } : { v: 1, preview: r.preview === true, keep, routes } };
}

/** @param {CohOptions | null | undefined} options @returns {boolean} */
export function isDefaultOptions(options) {
  return !options || (!options.preview && options.keep === COH_KEEP_DEFAULT && options.routes.length === 0 && options.intoOpen !== true);
}

/** Options that are all default are stored as empty. */
/** @param {CohOptions | null | undefined} options @returns {string} */
export function cohOptionsToText(options) {
  return isDefaultOptions(options) ? "" : JSON.stringify(options);
}

/** Fix 669: may the send write into the workbook while it is open in Excel? */
/** @param {CohOptions | null | undefined} options @returns {boolean} */
export function cohWriteIntoOpen(options) {
  return !!options && options.intoOpen === true;
}

/** How many recovery copies of the workbook to keep. */
/** @param {CohOptions | null | undefined} options @returns {number} */
export function cohKeepCopies(options) {
  return options ? options.keep : COH_KEEP_DEFAULT;
}

/**
 * The sheet and table a send goes to: the route of this cash / bank account when there is one, else the normal sheet and table.
 * @param {CohOptions | null | undefined} options
 * @param {{account: string, pdc: boolean, sheet: string, table: string}} base
 * @returns {{sheet: string, table: string, routed: boolean}}
 */
export function cohRouteFor(options, base) {
  const account = String(base.account || "").trim().toLowerCase();
  const list = base.pdc ? "pdc" : "cash";
  // Fix 668: a route names the account by its code (chosen from the chart); an older typed "code name" or a plain name also matches.
  const hit = options && account ? options.routes.find(r => {
    if (r.list !== list) return false;
    const mine = r.account.toLowerCase();
    return mine === account || mine.split(/\s+/)[0] === account;
  }) : null;
  if (!hit) return { sheet: base.sheet, table: base.table, routed: false };
  return { sheet: hit.sheet, table: hit.table || base.table, routed: true };
}

/**
 * Plain lines for the "Check before sending" box: one block per Excel row, one line per filled cell.
 * @param {{c: number, h?: string, v?: string, n?: number}[][]} rows
 * @returns {{label: string, text: string}[][]}
 */
export function cohPreviewRows(rows) {
  const letter = (/** @type {number} */ n) => { let s = ""; let x = Math.max(1, Math.round(n)); while (x > 0) { s = String.fromCharCode(65 + ((x - 1) % 26)) + s; x = Math.floor((x - 1) / 26); } return s; };
  return rows.map(cells => cells.map(cell => ({
    label: cell.h != null ? String(cell.h) : `Column ${cell.c} (${letter(cell.c)})`,
    text: cell.n != null ? String(cell.n.toFixed(2)) : String(cell.v ?? ""),
  })));
}

/**
 * The headings a table must have for this layout (only when columns are matched by heading name).
 * @param {CohLayout | null | undefined} layout @param {boolean} pdc @param {string[]} tableColumns @param {string} [kind]
 * @returns {string[]} the headings the table does not have
 */
export function cohMissingHeadings(layout, pdc, tableColumns, kind = "receipt") {
  if (!layout || layout.match !== "heading") return [];
  const have = new Set(tableColumns.map(n => String(n).trim().toLowerCase()));
  return (pdc ? (kind === "payment" && layout.pdcPay ? layout.pdcPay : layout.pdc) : layout.cash).filter(c => c.source !== "blank" && c.head && !have.has(c.head.trim().toLowerCase())).map(c => c.head);
}
