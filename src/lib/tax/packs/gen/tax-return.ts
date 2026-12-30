/**
 * Fix 958: the tax return of a General company: how often it is sent, when it is due and its own boxes, as saved inside
 * settings.general_tax (`taxReturn`). Plain rules only (no imports): the setup, the screens and the server read them.
 */
export type ReturnBox = {
  /** The number on the form of the tax office ("1", "4a"). */
  no: string;
  text: string;
  /** What the box shows: a source below, "calc" (other boxes) or "typed" (typed at each return). */
  src: string;
  /** Only for "calc": numbers of boxes above it, for example "2 + 3 - 5". */
  calc?: string;
};

export type GeneralReturn = {
  /** Length of a period in months. */
  months: number;
  /** The month a period starts in (1-12), for example 1 = January, April, July, October for a 3-month period. */
  startMonth: number;
  /** Days after the last day of the period until the return is due. */
  dueDays: number;
  /** First day of the first period sent from SJMR ("" = from the first document). */
  since: string;
  /** The form takes whole numbers only. */
  whole: boolean;
  boxes: ReturnBox[];
  /** The box that holds the amount to pay (its number). */
  payBox: string;
  /** Liability account the tax of a sent return stays on until it is paid. */
  account: string;
};

export const RETURN_MONTHS = [1, 2, 3, 4, 6, 12] as const;
export const RETURN_ACCOUNT = "6015";
export const MAX_RETURN_BOXES = 40;

/** Sources with a fixed meaning. `sign` tells how the source moves the amount to pay (0 = a value, not a tax). */
export const RETURN_SOURCES = {
  "sales-tax": "Sales with tax, value",
  "sales-std": "Sales at the normal rates, value",
  "sales-red": "Sales at the reduced rates, value",
  "sales-zero": "Zero-rated sales, value",
  "sales-exempt": "Exempt sales, value",
  "sales-out": "Out of scope sales, value",
  sales: "All sales, value",
  out: "Tax on sales",
  "buy-tax": "Purchases with tax, value",
  "buy-zero": "Purchases without tax, value",
  buy: "All purchases, value",
  in: "Tax claimed back",
  lost: "Tax on purchases that is not claimed back",
  "rc-value": "Reverse charge, value",
  "rc-out": "Reverse charge, tax we owe",
  "rc-in": "Reverse charge, tax claimed back",
  "other-out": "Tax on sales from journals",
  "other-in": "Tax claimed back from journals",
  earlier: "Left over from earlier periods",
  credit: "Credit from earlier returns",
  calc: "Other boxes added up",
  typed: "Typed at each return",
} as const;
export type FixedSource = keyof typeof RETURN_SOURCES;

/** Sources with a value of their own: one tax code (sales@ out@ buy@ in@) or one tax account (outacc: inacc:). */
const CODE_SRC = /^(sales|out|buy|in)@(.{1,20})$/;
const ACC_SRC = /^(outacc|inacc):([A-Za-z0-9][A-Za-z0-9.-]{0,11})$/;
export const isReturnSource = (s: string) => Object.hasOwn(RETURN_SOURCES, s) || CODE_SRC.test(s) || ACC_SRC.test(s);
export const codeSource = (s: string) => { const m = CODE_SRC.exec(s); return m ? { side: m[1] as "sales" | "out" | "buy" | "in", code: m[2] } : null; };
export const accountSource = (s: string) => { const m = ACC_SRC.exec(s); return m ? { side: m[1] === "outacc" ? ("output" as const) : ("input" as const), code: m[2] } : null; };

/** The name of a source on the screen. `accounts` = the tax accounts with what they are for. */
export function sourceText(src: string, accounts: ReadonlyArray<{ code: string; what: string }> = []): string {
  const c = codeSource(src);
  if (c) return { sales: "Sales, value", out: "Tax on sales", buy: "Purchases, value", in: "Tax claimed back" }[c.side] + `: ${c.code}`;
  const a = accountSource(src);
  if (a) {
    const what = accounts.find((x) => x.code === a.code)?.what.replace(/^(output|input)\s+/i, "");
    return `${a.side === "output" ? "Tax on sales" : "Tax claimed back"}: ${what || `account ${a.code}`}`;
  }
  return RETURN_SOURCES[src as FixedSource] ?? src;
}

const BOX_NO = /^[A-Za-z0-9][A-Za-z0-9.]{0,7}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9.-]{0,11}$/;
const clean = (v: unknown, max: number) => Array.from(String(v ?? "")).filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127).join("").trim().slice(0, max);
const realDay = (d: string) => DAY.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export type CalcTerm = { no: string; sign: 1 | -1 };
/** "2 + 3 - 5" as terms; null when it is not a list of box numbers with + and -. */
export function calcTerms(text: string): CalcTerm[] | null {
  const parts = String(text ?? "").replace(/[−–]/g, "-").replace(/\s+/g, "").match(/[+-]?[^+-]+/g);
  if (!parts || parts.join("") !== String(text).replace(/[−–]/g, "-").replace(/\s+/g, "")) return null;
  const out: CalcTerm[] = [];
  for (const p of parts) {
    const no = p.replace(/^[+-]/, "");
    if (!BOX_NO.test(no)) return null;
    out.push({ no, sign: p.startsWith("-") ? -1 : 1 });
  }
  return out.length ? out : null;
}

/** One plain reason per wrong box (`path` as on the setup screen), empty when all is good. */
export function returnProblems(r: GeneralReturn): Array<{ path: string; text: string; empty?: boolean }> {
  const out: Array<{ path: string; text: string; empty?: boolean }> = [];
  const add = (path: string, text: string, empty = false) => out.push({ path, text, ...(empty ? { empty } : {}) });
  if (!(RETURN_MONTHS as readonly number[]).includes(r.months)) add("taxReturn.months", "Choose how often you send it.");
  if (!Number.isInteger(r.startMonth) || r.startMonth < 1 || r.startMonth > 12) add("taxReturn.startMonth", "Choose a month.");
  if (!Number.isInteger(r.dueDays) || r.dueDays < 0 || r.dueDays > 366) add("taxReturn.dueDays", "0 to 366 days.");
  if (r.since && !realDay(r.since)) add("taxReturn.since", "Choose a date.");
  if (!ACCOUNT.test(r.account)) add("taxReturn.account", "Choose an account.");
  if (!r.boxes.length) add("taxReturn.boxes", "Add a box.");
  if (r.boxes.length > MAX_RETURN_BOXES) add("taxReturn.boxes", `Up to ${MAX_RETURN_BOXES} boxes.`);
  r.boxes.forEach((b, i) => {
    const at = `taxReturn.boxes.${i}`;
    if (!b.no) add(`${at}.no`, "Type its number.", true);
    else if (!BOX_NO.test(b.no)) add(`${at}.no`, "Letters, numbers and dots.");
    else if (r.boxes.some((x, j) => j < i && same(x.no, b.no))) add(`${at}.no`, `Box ${b.no} is there twice.`);
    if (!b.text) add(`${at}.text`, "Type its text.", true);
    if (!isReturnSource(b.src)) add(`${at}.src`, "Choose what it shows.");
    if (b.src !== "calc") return;
    const terms = calcTerms(b.calc || "");
    if (!b.calc) add(`${at}.calc`, "Type the boxes, for example 2 - 3.", true);
    else if (!terms) add(`${at}.calc`, "Use box numbers with + and -.");
    else {
      const wrong = terms.find((t) => !r.boxes.slice(0, i).some((x) => same(x.no, t.no)));
      if (wrong) add(`${at}.calc`, `Box ${wrong.no} must be above this one.`);
    }
  });
  if (r.boxes.length && !r.boxes.some((b) => same(b.no, r.payBox))) add("taxReturn.payBox", "Choose the box with the amount to pay.");
  return out;
}

/** Reads a saved return setup; null when it is not used. Values are cut to size, never invented. */
export function returnOf(v: unknown): GeneralReturn | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const whole = (x: unknown, fallback: number) => (x === "" || x == null || !Number.isFinite(Number(x)) ? fallback : Number(x));
  return {
    months: whole(o.months, 3),
    startMonth: whole(o.startMonth, 1),
    dueDays: whole(o.dueDays, -1),
    since: clean(o.since, 10),
    whole: o.whole === true,
    boxes: (Array.isArray(o.boxes) ? o.boxes.slice(0, MAX_RETURN_BOXES + 1) : []).map((raw) => {
      const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const src = clean(b.src, 40);
      return { no: clean(b.no, 8), text: clean(b.text, 120), src, ...(src === "calc" ? { calc: clean(b.calc, 80) } : {}) };
    }),
    payBox: clean(o.payBox, 8),
    account: clean(o.account, 12) || RETURN_ACCOUNT,
  };
}

/** The saved setup, or null when it is damaged (a screen never fails on it). */
export function savedReturn(v: unknown): GeneralReturn | null {
  const r = returnOf(v);
  return r && !returnProblems(r).length ? r : null;
}

// ------------------------------------------------------------------------------------------------------------------- periods

export type ReturnPeriod = { from: string; to: string; due: string };
const iso = (y: number, m0: number, d: number) => new Date(Date.UTC(y, m0, d)).toISOString().slice(0, 10);
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

const indexOf = (r: Pick<GeneralReturn, "months" | "startMonth">, day: string) => Math.floor(((Number(day.slice(0, 4)) - 2000) * 12 + Number(day.slice(5, 7)) - r.startMonth) / r.months);
const periodAt = (r: Pick<GeneralReturn, "months" | "startMonth" | "dueDays">, k: number): ReturnPeriod => {
  const m = r.startMonth - 1 + k * r.months;
  const to = iso(2000, m + r.months, 0);
  return { from: iso(2000, m, 1), to, due: addDays(to, r.dueDays) };
};
/** The period a day is in. */
export const periodOf = (r: Pick<GeneralReturn, "months" | "startMonth" | "dueDays">, day: string) => periodAt(r, indexOf(r, day));

/** The periods from `first` (a day in the first one) up to the one `today` is in, newest first, at most `max`. */
export function returnPeriods(r: Pick<GeneralReturn, "months" | "startMonth" | "dueDays">, first: string, today: string, max = 60): ReturnPeriod[] {
  const last = indexOf(r, today);
  const start = Math.max(Math.min(indexOf(r, first), last), last - max + 1);
  return Array.from({ length: last - start + 1 }, (_, i) => periodAt(r, last - i));
}

// --------------------------------------------------------------------------------------------------------------------- figures

export type ReturnValue = ReturnBox & { value: number };
/** A figure of the form: whole numbers when the form wants them, half away from zero. */
const wholeOf = (n: number) => Math.sign(n) * Math.round(Math.abs(n) + 1e-9) + 0;

/** The value of every box. `value` gives a source, `typed` the figures typed at this return (by box number), `round` the money rounding. */
export function boxValues(r: Pick<GeneralReturn, "boxes" | "whole">, value: (src: string) => number, typed: Readonly<Record<string, number>>, round: (n: number) => number): ReturnValue[] {
  const got = new Map<string, number>();
  return r.boxes.map((b) => {
    const raw = b.src === "calc" ? (calcTerms(b.calc || "") ?? []).reduce((n, t) => n + t.sign * (got.get(t.no.toLowerCase()) ?? 0), 0) : b.src === "typed" ? Number(typed[b.no]) || 0 : value(b.src);
    const n = r.whole ? wholeOf(raw) : round(raw) + 0;
    got.set(b.no.toLowerCase(), n);
    return { ...b, value: n };
  });
}

/** The sources a box is made of, also through the boxes it adds up. */
export function sourcesOf(boxes: readonly ReturnBox[], no: string): Set<string> {
  const out = new Set<string>();
  const walk = (n: string) => {
    const i = boxes.findIndex((b) => same(b.no, n));
    if (i < 0) return;
    if (boxes[i].src !== "calc") { out.add(boxes[i].src); return; }
    for (const t of calcTerms(boxes[i].calc || "") ?? []) if (boxes.slice(0, i).some((b) => same(b.no, t.no))) walk(t.no);
  };
  walk(no);
  return out;
}

/** What the box to pay leaves out, in plain words (a hint on the setup screen; the books are compared again at every return). */
export function payBoxGaps(r: GeneralReturn, setup: { reverseCharge: boolean; claims: boolean; outputs: readonly string[]; inputs: readonly string[] }): string[] {
  const used = [...sourcesOf(r.boxes, r.payBox)];
  if (used.some((s) => codeSource(s))) return []; // one rate at a time: not worked out here
  const pay = (value: (src: string) => number) => boxValues({ boxes: r.boxes, whole: false }, value, {}, (n) => Math.round(n * 1000) / 1000).find((b) => same(b.no, r.payBox))?.value ?? 0;
  const probe = (codes: readonly string[], side: "output" | "input", src: string) => {
    const each = (code: string) => codes.indexOf(code) + 1; // 1, 2, 3 ... on the accounts
    const all = codes.reduce((n, c) => n + each(c), 0);
    const got = pay((s) => (s === src ? all : accountSource(s)?.side === side && codes.includes(accountSource(s)!.code) ? each(accountSource(s)!.code) : 0));
    return got === (side === "output" ? all : -all);
  };
  const out: string[] = [];
  if (!probe(setup.outputs, "output", "out")) out.push("all the tax on sales");
  if (setup.claims && !probe(setup.inputs, "input", "in")) out.push("the tax you claim back");
  const byAccount = used.some((s) => accountSource(s));
  if (setup.reverseCharge && !byAccount && (pay((s) => (s === "rc-out" ? 1 : 0)) !== 1 || pay((s) => (s === "rc-in" ? 1 : 0)) !== -1)) out.push("the reverse charge");
  return out;
}

/** The usual boxes for a setup: a start the person changes until it looks like the form of the tax office. */
export function usualBoxes(s: { taxName: string; kinds: ReadonlySet<string>; claims: boolean; reverseCharge: boolean; extras: ReadonlyArray<{ name: string; output: string; input: string; scope: string }>; main: { output: string; input: string }; split: boolean }): Pick<GeneralReturn, "boxes" | "payBox"> {
  const boxes: ReturnBox[] = [];
  const add = (text: string, src: string, calc?: string) => { boxes.push({ no: String(boxes.length + 1), text, src, ...(calc ? { calc } : {}) }); return String(boxes.length); };
  const plus: string[] = [];
  const minus: string[] = [];
  add("Sales with tax", "sales-tax");
  // each tax in its own box when there are more taxes (a split tax stays one box)
  const own = s.extras.length > 0 && !s.split;
  if (own) {
    plus.push(add(`${s.taxName} on sales`, `outacc:${s.main.output}`));
    for (const x of s.extras) if (x.scope !== "purchases") plus.push(add(`${x.name} on sales`, `outacc:${x.output}`));
  } else plus.push(add(`${s.taxName} on sales`, "out"));
  if (s.kinds.has("zero")) add("Zero-rated sales", "sales-zero");
  if (s.kinds.has("exempt")) add("Exempt sales", "sales-exempt");
  if (s.reverseCharge) plus.push(add(`${s.taxName} we owe on reverse charge`, "rc-out"));
  if (s.claims) {
    add("Purchases with tax", "buy-tax");
    if (own) {
      minus.push(add(`${s.taxName} claimed back`, `inacc:${s.main.input}`));
      for (const x of s.extras) if (x.scope !== "sales") minus.push(add(`${x.name} claimed back`, `inacc:${x.input}`));
    } else minus.push(add(`${s.taxName} claimed back`, "in"));
    if (s.reverseCharge) minus.push(add(`${s.taxName} claimed back on reverse charge`, "rc-in"));
  }
  const payBox = add("To pay (minus = to get back)", "calc", plus.join(" + ") + minus.map((n) => ` - ${n}`).join(""));
  return { boxes, payBox };
}
