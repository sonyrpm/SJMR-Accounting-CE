import { DEDICATED_PACK_COUNTRIES, NO_COUNTRY, WORLD_COUNTRIES } from "../../../world-countries.ts";
import { returnOf, returnProblems, savedReturn, type GeneralReturn } from "./tax-return.ts";

/**
 * Fix 639: the tax setup of a General company (any country). Stored as JSON text in settings.general_tax.
 * It imports only plain rules (the country list, Fix 640; the tax return, Fix 958): meta.ts, screens and the server all read it.
 */
export type GeneralTax = {
  /** false = the company has no tax at all: every document is saved with no tax. */
  taxOn: boolean;
  /** What the tax is called on screens and prints ("VAT", "GST", "Sales tax" ...). */
  taxName: string;
  /** What the tax number of the company and its parties is called ("TIN", "Tax number" ...). */
  taxIdLabel: string;
  /** Country name and 2-letter code, only printed and kept in backups. */
  countryName: string;
  countryCode: string;
  /** New lines start with prices that include the tax. */
  pricesIncl: boolean;
  /** Usual rate in percent while the tax is on (0 while it is off). */
  defaultRatePct: number;
  /**
   * Fix 640: the tax split into 2 or 3 parts (for example State 50% + Federal 50% of the rate), each posted on its own pair of accounts
   * (GEN_PART_ACCOUNTS). Empty = one tax on one pair of accounts.
   */
  parts: GeneralTaxPart[];
  /** Fix 640: purchase bills may be marked reverse charge (the company charges itself the tax). Off = refused. */
  reverseCharge: boolean;
  /**
   * Fix 640: input tax on bills: "yes" = recoverable (posted to input tax), "no" = never (added to the cost), "bill" = chosen per bill.
   * Fix 645: "partial" = recoverPct % of the tax of every taxed bill (also reverse charge) is recovered, the rest goes into the cost.
   */
  inputRecovery: "yes" | "no" | "bill" | "partial";
  /** Fix 645: recovered share in % while inputRecovery is "partial" (above 0, below 100, up to 2 decimals); else 100. */
  recoverPct: number;
  /**
   * Fix 643: more rates besides the usual one (reduced, special, zero ...), each with an optional name. Saved into the company's rate
   * list; a rate already in the list is kept as it is. Up to 10.
   */
  rates: GeneralTaxRate[];
  /**
   * Fix 647: up to 6 (Fix 956) extra taxes on top of the line's own tax: a percentage (optionally compound: on the net plus the taxes before it)
   * or a fixed amount per unit, on sales, purchases or both, each posted on its own pair of accounts.
   */
  extras: GeneralExtraTax[];
  /** Fix 957: taxes kept back from a payment (withholding tax), up to 3. They work also in a company without a tax of its own. */
  withholding: GeneralWithholding[];
  /** Fix 958: the tax return with the company's own boxes; null = not used. */
  taxReturn: GeneralReturn | null;
};

/**
 * Fix 957: a tax that is kept back from a payment: a customer keeps it back from us (asset: we claim it from the tax office), or we keep
 * it back from a vendor (liability: we owe it to the tax office). The invoice or bill does not change.
 */
export type GeneralWithholding = {
  /** Stays the same for life ("w1" ...): saved receipts and payments point to it. */
  id: string;
  name: string;
  /** Usual percent; the amount can be typed on each receipt. */
  pct: number;
  /** What the percent is worked out on: the price before tax, the total with the tax, or the tax alone. */
  base: "net" | "total" | "tax";
  /** sales = customers keep it back; purchases = we keep it back from vendors. */
  scope: "both" | "sales" | "purchases";
  asset: string;
  liability: string;
};

export type GeneralTaxRate = { name: string; pct: number };

export type GeneralExtraTax = {
  name: string;
  kind: "percent" | "fixed";
  /** percent: 0-100 (4 decimals); fixed: amount per unit (above 0, 4 decimals). */
  value: number;
  /** percent only: the base also holds the line's own tax and the extra taxes before this one. */
  compound: boolean;
  scope: "both" | "sales" | "purchases";
  /** Fix 956: the tax codes of the rates it goes on (at least one). Absent = every rate above 0%. */
  rates?: string[];
  /** Fix 648: account codes chosen by the administrator (default GEN_EXTRA_ACCOUNTS). */
  output: string;
  input: string;
};

/** Fix 648: parts 2 and 3 may name their own accounts (part 1 always uses the usual tax accounts). Empty = GEN_PART_ACCOUNTS. */
export type GeneralTaxPart = { name: string; sharePct: number; output?: string; input?: string };

/** Accounts of each part, in order: part 1 keeps the usual tax accounts. */
/** Fix 642: the message when reverse charge and "input tax never recoverable" are chosen together. */
export const REVERSE_NOT_WITH_NO_RECOVERY = "Reverse charge cannot be used while input tax is never recoverable. Turn one of them off.";

export const GEN_PART_ACCOUNTS: ReadonlyArray<{ output: string; input: string }> = [
  { output: "6014", input: "2010" },
  { output: "6016", input: "2011" },
  { output: "6017", input: "2012" },
];

/** Fix 647: suggested accounts of the extra taxes, in order (the administrator may choose others, Fix 648). */
export const GEN_EXTRA_ACCOUNTS: ReadonlyArray<{ output: string; input: string }> = [
  { output: "6021", input: "2021" },
  { output: "6022", input: "2022" },
  { output: "6023", input: "2023" },
  { output: "6024", input: "2024" },
  { output: "6025", input: "2025" },
  { output: "6026", input: "2026" },
];
export const MAX_GEN_EXTRAS = GEN_EXTRA_ACCOUNTS.length;

/** Fix 957: suggested accounts of the taxes kept back, in order: by customers (asset) and from vendors (liability). */
export const GEN_WHT_ACCOUNTS: ReadonlyArray<{ asset: string; liability: string }> = [
  { asset: "2031", liability: "6031" },
  { asset: "2032", liability: "6032" },
  { asset: "2033", liability: "6033" },
];
export const MAX_GEN_WHT = GEN_WHT_ACCOUNTS.length;

/** Fix 957: the accounts the taxes kept back post on (only the side each one is used on). */
export function withholdingAccountsOf(list: ReadonlyArray<Pick<GeneralWithholding, "name" | "scope" | "asset" | "liability">>): Array<{ code: string; side: "output" | "input"; what: string }> {
  return list.flatMap((w) => [
    ...(w.scope !== "purchases" ? [{ code: w.asset, side: "input" as const, what: `${w.name} kept back by customers` }] : []),
    ...(w.scope !== "sales" ? [{ code: w.liability, side: "output" as const, what: `${w.name} kept back from vendors` }] : []),
  ]);
}

/** Fix 648: the accounts each part posts on (part 1 the usual tax accounts; parts 2 and 3 their own choice, else the defaults). */
export function partAccountsOf(value: Pick<GeneralTax, "parts">): Array<{ output: string; input: string }> {
  return value.parts.map((p, i) => (i === 0 ? { ...GEN_PART_ACCOUNTS[0] } : { output: p.output || GEN_PART_ACCOUNTS[i].output, input: p.input || GEN_PART_ACCOUNTS[i].input }));
}

/** Fix 648: every tax account the setup posts on: the usual pair, the parts, the extra taxes, with what it is for. */
export function taxAccountsOf(value: Pick<GeneralTax, "parts" | "extras" | "taxName">): Array<{ code: string; side: "output" | "input"; what: string }> {
  const out: Array<{ code: string; side: "output" | "input"; what: string }> = [
    { code: GEN_PART_ACCOUNTS[0].output, side: "output", what: `output ${value.taxName}` },
    { code: GEN_PART_ACCOUNTS[0].input, side: "input", what: `input ${value.taxName}` },
  ];
  partAccountsOf(value).forEach((a, i) => {
    if (i === 0) return;
    out.push({ code: a.output, side: "output", what: `output ${value.taxName} - ${value.parts[i].name}` }, { code: a.input, side: "input", what: `input ${value.taxName} - ${value.parts[i].name}` });
  });
  for (const x of value.extras) out.push({ code: x.output, side: "output", what: `output ${x.name}` }, { code: x.input, side: "input", what: `input ${x.name}` });
  return out;
}

const ACCOUNT_CODE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,11}$/;

export const GENERAL_TAX_DEFAULT: GeneralTax = {
  taxOn: false,
  taxName: "Tax",
  taxIdLabel: "Tax number",
  countryName: "",
  countryCode: "",
  pricesIncl: false,
  defaultRatePct: 0,
  parts: [],
  reverseCharge: false,
  inputRecovery: "yes",
  recoverPct: 100,
  rates: [],
  extras: [],
  withholding: [],
  taxReturn: null,
};

const WORD = /^[\p{L}\p{N}][\p{L}\p{N} .&/()'-]*$/u;

function text(v: unknown, max: number): string {
  return Array.from(String(v ?? ""))
    .filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127)
    .join("")
    .trim()
    .slice(0, max);
}

function share(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n < 100 ? Math.round(n * 100) / 100 : 0;
}

/** Saved parts: kept only when 2 or 3 good parts add up to 100%. */
function partsOf(v: unknown): GeneralTaxPart[] {
  if (!Array.isArray(v)) return [];
  const list = v.slice(0, 3).map((p, i) => {
    const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
    const name = text(o.name, 20);
    const output = text(o.output, 12);
    const input = text(o.input, 12);
    return {
      name: name && WORD.test(name) ? name : "",
      sharePct: share(o.sharePct),
      ...(i > 0 && ACCOUNT_CODE.test(output) ? { output } : {}),
      ...(i > 0 && ACCOUNT_CODE.test(input) ? { input } : {}),
    };
  });
  const names = new Set(list.map((p) => p.name.toLowerCase()));
  const sum = Math.round(list.reduce((a, p) => a + p.sharePct, 0) * 100) / 100;
  return list.length >= 2 && list.every((p) => p.name && p.sharePct > 0) && names.size === list.length && sum === 100 ? list : [];
}

/** Fix 956: the tax codes an extra tax goes on: up to 20 letters each, no repeats; undefined = every taxed rate. */
function extraRates(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const seen = new Set<string>();
  const list = v.map((c) => text(c, 20)).filter((c) => c && !seen.has(c.toLowerCase()) && Boolean(seen.add(c.toLowerCase())));
  return list.length ? list.slice(0, 30) : undefined;
}

/** Fix 647: saved extra taxes: good ones only, at most 6 (accounts default to GEN_EXTRA_ACCOUNTS). */
function extrasOf(v: unknown): GeneralExtraTax[] {
  if (!Array.isArray(v)) return [];
  const out: GeneralExtraTax[] = [];
  for (const [i, raw] of v.slice(0, MAX_GEN_EXTRAS).entries()) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const name = text(o.name, 20);
    const kind = o.kind === "fixed" ? "fixed" : "percent";
    const value = Number(o.value);
    if (!name || !WORD.test(name) || !Number.isFinite(value) || value <= 0 || (kind === "percent" && value > 100)) continue;
    const scope = o.scope === "sales" || o.scope === "purchases" ? o.scope : "both";
    const output = text(o.output, 12);
    const input = text(o.input, 12);
    const rates = extraRates(o.rates);
    out.push({
      name, kind, value: Math.round(value * 10000) / 10000, compound: kind === "percent" && o.compound === true, scope, ...(rates ? { rates } : {}),
      output: ACCOUNT_CODE.test(output) ? output : GEN_EXTRA_ACCOUNTS[i].output,
      input: ACCOUNT_CODE.test(input) ? input : GEN_EXTRA_ACCOUNTS[i].input,
    });
  }
  return out;
}

/** Fix 957: saved taxes kept back: good ones only, each with its own id. */
function withholdingOf(v: unknown): GeneralWithholding[] {
  if (!Array.isArray(v)) return [];
  const out: GeneralWithholding[] = [];
  for (const raw of v.slice(0, MAX_GEN_WHT)) {
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const name = text(o.name, 30);
    const pct = Number(o.pct);
    if (!name || !WORD.test(name) || !Number.isFinite(pct) || pct <= 0 || pct > 100) continue;
    const id = freeWhtId(text(o.id, 12), out.map((x) => x.id));
    const n = Number(id.slice(1)) - 1;
    const own = GEN_WHT_ACCOUNTS[n] ?? GEN_WHT_ACCOUNTS[out.length];
    const asset = text(o.asset, 12);
    const liability = text(o.liability, 12);
    out.push({
      id, name, pct: Math.round(pct * 10000) / 10000, base: o.base === "total" || o.base === "tax" ? o.base : "net",
      scope: o.scope === "sales" || o.scope === "purchases" ? o.scope : "both",
      asset: ACCOUNT_CODE.test(asset) ? asset : own.asset, liability: ACCOUNT_CODE.test(liability) ? liability : own.liability,
    });
  }
  return out;
}

/** `id` when it is good and free, else the next one never used in the list ("w1", "w2" ...). */
export function freeWhtId(id: string, taken: readonly string[]): string {
  if (/^w[1-9]\d{0,5}$/.test(id) && !taken.includes(id)) return id;
  for (let n = 1; ; n += 1) if (!taken.includes(`w${n}`)) return `w${n}`;
}

/** Fix 643: saved extra rates: good ones only, no repeats of a percentage, at most 10. */
function ratesOf(v: unknown): GeneralTaxRate[] {
  if (!Array.isArray(v)) return [];
  const out: GeneralTaxRate[] = [];
  for (const r of v.slice(0, 10)) {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const pct = Number(o.pct);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100 || Math.round(pct * 10000) / 10000 !== pct) continue;
    if (out.some((x) => x.pct === pct)) continue;
    const name = text(o.name, 30);
    out.push({ name: name && WORD.test(name) ? name : "", pct });
  }
  return out;
}

/** Fix 645: recovery mode and share; a damaged partial share falls back to full recovery. */
function recoveryOf(taxOn: boolean, obj: Record<string, unknown>): { inputRecovery: GeneralTax["inputRecovery"]; recoverPct: number } {
  const mode = obj.inputRecovery;
  if (!taxOn) return { inputRecovery: "yes", recoverPct: 100 };
  if (mode === "no" || mode === "bill") return { inputRecovery: mode, recoverPct: 100 };
  if (mode === "partial") {
    const pct = Number(obj.recoverPct);
    if (Number.isFinite(pct) && pct > 0 && pct < 100 && Math.round(pct * 100) / 100 === pct) return { inputRecovery: "partial", recoverPct: pct };
  }
  return { inputRecovery: "yes", recoverPct: 100 };
}

function rate(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 10000) / 10000 : 0;
}

/** Reads a saved setup (JSON text or object). Anything missing or damaged takes the default, so a screen never fails on it. */
export function parseGeneralTax(raw: unknown): GeneralTax {
  let obj: Record<string, unknown> = {};
  if (raw && typeof raw === "object") obj = raw as Record<string, unknown>;
  else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") obj = parsed as Record<string, unknown>;
    } catch {
      obj = {};
    }
  }
  const taxOn = obj.taxOn === true;
  const name = text(obj.taxName, 20);
  const label = text(obj.taxIdLabel, 30);
  const code = text(obj.countryCode, 2).toUpperCase();
  return {
    taxOn,
    taxName: name && WORD.test(name) ? name : GENERAL_TAX_DEFAULT.taxName,
    taxIdLabel: label && WORD.test(label) ? label : GENERAL_TAX_DEFAULT.taxIdLabel,
    countryName: text(obj.countryName, 60),
    countryCode: /^[A-Z]{2}$/.test(code) ? code : "",
    pricesIncl: obj.pricesIncl === true,
    defaultRatePct: taxOn ? rate(obj.defaultRatePct) : 0,
    parts: taxOn ? partsOf(obj.parts) : [],
    reverseCharge: taxOn && obj.reverseCharge === true,
    ...recoveryOf(taxOn, obj),
    rates: taxOn ? ratesOf(obj.rates) : [],
    extras: taxOn ? extrasOf(obj.extras) : [],
    withholding: withholdingOf(obj.withholding),
    taxReturn: savedReturn(obj.taxReturn),
  };
}


/** Checks a setup typed on the screen. Returns the clean setup or one plain reason. */
export function checkGeneralTax(input: Record<string, unknown>): { ok: true; value: GeneralTax } | { ok: false; error: string } {
  const name = text(input.taxName, 40);
  const label = text(input.taxIdLabel, 40);
  const code = text(input.countryCode, 10).toUpperCase();
  const taxOn = input.taxOn === true;
  // Fix 640: the country comes from the world list; the UAE and India have their own country with their own tax rules.
  if (DEDICATED_PACK_COUNTRIES.includes(code)) return { ok: false, error: "This country has its own country choice with its own tax rules (UAE, India). Choose it instead of General." };
  const listed = code === NO_COUNTRY[0] ? NO_COUNTRY : WORLD_COUNTRIES.find(([k]) => k === code);
  if (!listed) return { ok: false, error: "Choose the country of the company." };
  input = { ...input, countryName: listed[1] };
  if (taxOn) {
    if (!name || name.length > 20 || !WORD.test(name)) return { ok: false, error: "Type what the tax is called (up to 20 letters, for example VAT)." };
    if (!label || label.length > 30 || !WORD.test(label)) return { ok: false, error: "Type what the tax number is called (up to 30 letters, for example TIN)." };
    const pct = Number(input.defaultRatePct);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) return { ok: false, error: "The usual tax rate must be above 0 and up to 100%." };
    if (Math.round(pct * 10000) / 10000 !== pct) return { ok: false, error: "The usual tax rate can have up to 4 decimals." };
    const raw = Array.isArray(input.parts) ? input.parts : [];
    if (raw.length === 1 || raw.length > 3) return { ok: false, error: "Split the tax into 2 or 3 parts, or use no parts." };
    if (raw.length) {
      const seen = new Set<string>();
      let sum = 0;
      for (const [i, p] of raw.entries()) {
        const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
        const n = text(o.name, 40);
        if (!n || n.length > 20 || !WORD.test(n)) return { ok: false, error: `Type the name of part ${i + 1} (up to 20 letters, for example State).` };
        if (seen.has(n.toLowerCase())) return { ok: false, error: "Each part needs its own name." };
        seen.add(n.toLowerCase());
        const sp = Number(o.sharePct);
        if (!Number.isFinite(sp) || sp <= 0 || sp >= 100 || Math.round(sp * 100) / 100 !== sp) return { ok: false, error: `The share of part ${i + 1} must be above 0 and below 100%, with up to 2 decimals.` };
        sum += sp;
      }
      if (Math.round(sum * 100) / 100 !== 100) return { ok: false, error: "The shares of the parts must add up to 100%." };
    }
    if (input.inputRecovery != null && !["yes", "no", "bill", "partial"].includes(String(input.inputRecovery))) return { ok: false, error: "Choose whether input tax is recoverable." };
    if (input.inputRecovery === "partial") {
      const rp = Number(input.recoverPct);
      if (!Number.isFinite(rp) || rp <= 0 || rp >= 100 || Math.round(rp * 100) / 100 !== rp) return { ok: false, error: "The recovered share must be above 0 and below 100%, with up to 2 decimals." };
    }
    // Fix 643: the extra rates (name optional, 0 to 100 %, up to 4 decimals, no repeats, not the usual rate again)
    const extra = Array.isArray(input.rates) ? input.rates : [];
    if (extra.length > 10) return { ok: false, error: "Up to 10 more rates." };
    const pcts = new Set<number>([pct]);
    for (const [i, r] of extra.entries()) {
      const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
      const rp = Number(o.pct);
      if (o.pct === "" || o.pct == null || !Number.isFinite(rp) || rp < 0 || rp > 100 || Math.round(rp * 10000) / 10000 !== rp) return { ok: false, error: `More rates, line ${i + 1}: type a rate from 0 to 100% (up to 4 decimals).` };
      if (pcts.has(rp)) return { ok: false, error: `More rates, line ${i + 1}: ${rp}% is already in the list.` };
      pcts.add(rp);
      const rn = text(o.name, 40);
      if (rn && (rn.length > 30 || !WORD.test(rn))) return { ok: false, error: `More rates, line ${i + 1}: the name can have up to 30 letters.` };
    }
    // Fix 647: extra taxes (name, percentage or fixed per unit, compound, use)
    const extras = Array.isArray(input.extras) ? input.extras : [];
    if (extras.length > MAX_GEN_EXTRAS) return { ok: false, error: `Up to ${MAX_GEN_EXTRAS} extra taxes.` };
    const taken = new Set<string>([name.toLowerCase(), ...raw.map((p) => text((p as Record<string, unknown>)?.name, 40).toLowerCase())]);
    for (const [i, x] of extras.entries()) {
      const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
      const n = text(o.name, 40);
      if (!n || n.length > 20 || !WORD.test(n)) return { ok: false, error: `Extra tax ${i + 1}: type its name (up to 20 letters).` };
      if (taken.has(n.toLowerCase())) return { ok: false, error: `Extra tax ${i + 1}: the name ${n} is already used.` };
      taken.add(n.toLowerCase());
      const kind = o.kind === "fixed" ? "fixed" : o.kind === "percent" || o.kind == null ? "percent" : "";
      if (!kind) return { ok: false, error: `Extra tax ${n}: choose a percentage or a fixed amount per unit.` };
      const v = Number(o.value);
      if (!Number.isFinite(v) || v <= 0 || Math.round(v * 10000) / 10000 !== v || (kind === "percent" && v > 100)) return { ok: false, error: `Extra tax ${n}: ${kind === "percent" ? "the rate must be above 0 and up to 100%" : "the amount per unit must be above 0"}, with up to 4 decimals.` };
      if (kind === "fixed" && o.compound === true) return { ok: false, error: `Extra tax ${n}: only a percentage can be compound.` };
      if (o.scope != null && !["both", "sales", "purchases"].includes(String(o.scope))) return { ok: false, error: `Extra tax ${n}: choose where it is used.` };
      if (o.rates != null && !extraRates(o.rates)) return { ok: false, error: `Extra tax ${n}: choose at least one rate it goes on.` };
      for (const side of ["output", "input"] as const) {
        const c = text(o[side], 20);
        if (c && !ACCOUNT_CODE.test(c)) return { ok: false, error: `Extra tax ${n}: the ${side} account code is not valid.` };
      }
    }
    // Fix 648: parts 2 and 3 may name their accounts
    for (const [i, p] of raw.entries()) {
      if (i === 0) continue;
      for (const side of ["output", "input"] as const) {
        const c = text((p as Record<string, unknown>)?.[side], 20);
        if (c && !ACCOUNT_CODE.test(c)) return { ok: false, error: `Part ${i + 1}: the ${side} account code is not valid.` };
      }
    }
    if (input.reverseCharge === true && extras.length) return { ok: false, error: "Extra taxes cannot be used together with reverse charge yet. Turn one of them off." };
    // Fix 642: reverse charge claims the input tax back in the same return, which a company whose input tax is never recoverable cannot do
    if (taxOn && input.reverseCharge === true && input.inputRecovery === "no") return { ok: false, error: REVERSE_NOT_WITH_NO_RECOVERY };
  }
  // Fix 957: the taxes kept back from a payment; also in a company without a tax of its own
  const kept = Array.isArray(input.withholding) ? input.withholding : [];
  if (kept.length > MAX_GEN_WHT) return { ok: false, error: `Up to ${MAX_GEN_WHT} taxes kept back.` };
  const keptNames = new Set<string>();
  for (const [i, w] of kept.entries()) {
    const o = (w && typeof w === "object" ? w : {}) as Record<string, unknown>;
    const n = text(o.name, 40);
    if (!n || n.length > 30 || !WORD.test(n)) return { ok: false, error: `Tax kept back ${i + 1}: type its name (up to 30 letters).` };
    if (keptNames.has(n.toLowerCase())) return { ok: false, error: `Tax kept back: the name ${n} is in the list twice.` };
    keptNames.add(n.toLowerCase());
    const v = Number(o.pct);
    if (!Number.isFinite(v) || v <= 0 || v > 100 || Math.round(v * 10000) / 10000 !== v) return { ok: false, error: `${n}: the percent must be above 0 and up to 100, with up to 4 decimals.` };
    if (o.base != null && !["net", "total", "tax"].includes(String(o.base))) return { ok: false, error: `${n}: choose what it is worked out on.` };
    if (o.scope != null && !["both", "sales", "purchases"].includes(String(o.scope))) return { ok: false, error: `${n}: choose who keeps it back.` };
    for (const side of ["asset", "liability"] as const) {
      const c = text(o[side], 20);
      if (c && !ACCOUNT_CODE.test(c)) return { ok: false, error: `${n}: the account code ${c} is not valid.` };
    }
  }
  // Fix 958: the tax return and its boxes
  const ret = returnOf(input.taxReturn);
  const wrong = ret ? returnProblems(ret)[0] : undefined;
  if (wrong) {
    const box = /^taxReturn\.boxes\.(\d+)\./.exec(wrong.path);
    return { ok: false, error: `Tax return${box ? `, line ${Number(box[1]) + 1}` : ""}: ${wrong.text}` };
  }
  const value = parseGeneralTax({ ...input, taxOn, taxName: name, taxIdLabel: label, countryCode: code });
  // Fix 648: one account for one purpose: no account may serve two parts or taxes
  const seen = new Map<string, string>();
  for (const a of [...taxAccountsOf(value), ...withholdingAccountsOf(value.withholding), ...(value.taxReturn ? [{ code: value.taxReturn.account, what: "the tax to pay" }] : [])]) {
    const k = a.code.toUpperCase();
    if (seen.has(k)) return { ok: false, error: `Account ${a.code} is chosen for both ${seen.get(k)} and ${a.what}. Choose another account.` };
    seen.set(k, a.what);
  }
  return { ok: true, value };
}

/** Name of a rate in the company's rate list, for example "VAT@16%". */
export function generalRateName(taxName: string, pct: number): string {
  return `${taxName}@${pct}%`;
}
