/**
 * Fix 954: the tax setup screen of a General company, without React: what is typed (GeneralTaxDraft + the one rate list), the ready
 * patterns, a plain message for each wrong box, the one-line summary of each section and the list of changes shown before the setup
 * is activated. The server checks everything again (tax/packs/gen/profile.ts checkGeneralTax, checkRateList below).
 */
import { TAX_CATEGORIES, checkTaxCode, taxCodeOf, type TaxCategory, type TaxCodeRow, type TaxScope } from "./tax-code.ts";
import { GEN_EXTRA_ACCOUNTS, GEN_PART_ACCOUNTS, GEN_WHT_ACCOUNTS, MAX_GEN_EXTRAS, MAX_GEN_WHT, freeWhtId, partAccountsOf, taxAccountsOf, withholdingAccountsOf, type GeneralTax, type GeneralWithholding } from "./tax/packs/gen/profile.ts";
import { RETURN_ACCOUNT, periodOf, addDays, returnOf, returnProblems, sourceText, usualBoxes, type GeneralReturn } from "./tax/packs/gen/tax-return.ts";

/** Fix 647: an extra tax as typed. */
export type ExtraDraft = { name: string; kind: "percent" | "fixed"; value: string; compound: boolean; scope: "both" | "sales" | "purchases"; output: string; input: string; /** Fix 956: the short codes of the rates it goes on; null = every taxed rate */ rates: string[] | null };
/** Fix 648: parts 2 and 3 may name their own accounts (empty = the suggested ones). */
export type PartDraft = { name: string; sharePct: string; output: string; input: string };

/** Fix 957: a tax kept back from a payment, as typed. */
export type WhtDraft = { id: string; name: string; pct: string; base: GeneralWithholding["base"]; scope: GeneralWithholding["scope"]; asset: string; liability: string };

export type GeneralTaxDraft = {
  taxOn: boolean;
  taxName: string;
  taxIdLabel: string;
  countryName: string;
  countryCode: string;
  defaultRatePct: string;
  pricesIncl: boolean;
  reverseCharge: boolean;
  inputRecovery: "yes" | "no" | "bill" | "partial";
  /** Fix 645: recovered share in % when only part of the input tax is recovered. */
  recoverPct: string;
  parts: PartDraft[];
  extras: ExtraDraft[];
  /** Fix 957: taxes kept back from a payment (withholding tax). */
  withholding: WhtDraft[];
  /** Fix 958: the tax return; null = not used. */
  taxReturn: GeneralReturn | null;
  /** Fix 643: more rates besides the usual one (company creation; Settings keeps them in the rate list). */
  rates: { name: string; pct: string }[];
};

/** A row of the one rate list. `id` is empty for a new rate. The first active row is the usual rate. */
export type RateDraft = {
  id: string;
  name: string;
  pct: string;
  category: TaxCategory;
  code: string;
  label: string;
  scope: TaxScope;
  authority: string;
  exemptReason: string;
  validFrom: string;
  validTo: string;
  active: boolean;
};

export type TaxForm = { setup: GeneralTaxDraft; rates: RateDraft[] };

export const KIND_LABEL: Record<TaxCategory, string> = { standard: "Normal", reduced: "Reduced", zero: "Zero-rated", exempt: "Exempt", out_of_scope: "Out of scope" };
export const isTaxed = (c: TaxCategory) => c === "standard" || c === "reduced";
export const MAX_EXTRAS = MAX_GEN_EXTRAS;
export const MAX_RATES = 30;
export const MAX_WHT = MAX_GEN_WHT;

const obj = (v: unknown) => (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");

export function generalDraftOf(json: string | undefined | null): GeneralTaxDraft {
  let o: Record<string, unknown> = {};
  try {
    o = obj(JSON.parse(String(json || "{}")));
  } catch {
    o = {};
  }
  return {
    taxOn: o.taxOn === true,
    taxName: typeof o.taxName === "string" ? o.taxName : "VAT",
    taxIdLabel: typeof o.taxIdLabel === "string" ? o.taxIdLabel : "Tax number",
    countryName: str(o.countryName) || (str(o.countryCode) ? "" : "None"),
    // Fix 643: a new General company starts with country "None" (ZZ); the person may pick a country instead
    countryCode: str(o.countryCode) || "ZZ",
    defaultRatePct: o.defaultRatePct == null || (o.defaultRatePct === 0 && o.taxOn !== true) ? "" : String(o.defaultRatePct),
    pricesIncl: o.pricesIncl === true,
    reverseCharge: o.reverseCharge === true,
    inputRecovery: o.inputRecovery === "no" || o.inputRecovery === "bill" || o.inputRecovery === "partial" ? o.inputRecovery : "yes",
    recoverPct: o.inputRecovery === "partial" && o.recoverPct != null ? String(o.recoverPct) : "",
    parts: (Array.isArray(o.parts) ? o.parts.slice(0, 3) : []).map(obj).map((r) => ({ name: str(r.name), sharePct: r.sharePct == null ? "" : String(r.sharePct), output: str(r.output), input: str(r.input) })),
    extras: (Array.isArray(o.extras) ? o.extras.slice(0, MAX_EXTRAS) : []).map(obj).map((r) => ({
      name: str(r.name),
      kind: r.kind === "fixed" ? "fixed" : "percent",
      value: r.value == null ? "" : String(r.value),
      compound: r.compound === true,
      scope: r.scope === "sales" || r.scope === "purchases" ? r.scope : "both",
      output: str(r.output),
      input: str(r.input),
      rates: Array.isArray(r.rates) ? r.rates.map(str).filter(Boolean) : null,
    })),
    withholding: (Array.isArray(o.withholding) ? o.withholding.slice(0, MAX_WHT) : []).map(obj).reduce<WhtDraft[]>((list, r) => [...list, {
      id: freeWhtId(str(r.id), list.map((x) => x.id)),
      name: str(r.name),
      pct: r.pct == null ? "" : String(r.pct),
      base: r.base === "total" || r.base === "tax" ? r.base : "net",
      scope: r.scope === "sales" || r.scope === "purchases" ? r.scope : "both",
      asset: str(r.asset),
      liability: str(r.liability),
    }], []),
    taxReturn: returnOf(o.taxReturn),
    rates: (Array.isArray(o.rates) ? o.rates.slice(0, 10) : []).map(obj).map((r) => ({ name: str(r.name), pct: r.pct == null ? "" : String(r.pct) })),
  };
}

/** A figure while it is typed: a clean number as a number, anything else ("0.", "") as text, so the box never loses a character. */
const typed = (v: string) => (v.trim() !== "" && String(Number(v)) === v ? Number(v) : v);

/** The draft as the JSON text the server checks (tax/packs/gen/profile.ts checkGeneralTax). */
export function generalJsonOf(d: GeneralTaxDraft): string {
  return JSON.stringify({
    ...d,
    defaultRatePct: d.taxOn ? typed(d.defaultRatePct) : 0,
    recoverPct: d.inputRecovery === "partial" ? Number(d.recoverPct) : 100,
    parts: d.taxOn ? d.parts.map((p) => ({ name: p.name, sharePct: Number(p.sharePct), ...(p.output ? { output: p.output } : {}), ...(p.input ? { input: p.input } : {}) })) : [],
    extras: d.taxOn ? d.extras.map((x) => ({ ...x, value: typed(x.value), compound: x.kind === "percent" && x.compound, rates: x.rates ?? undefined })) : [],
    withholding: d.withholding.map((w) => ({ ...w, pct: typed(w.pct) })),
    rates: d.taxOn ? d.rates.map((r) => ({ name: r.name, pct: r.pct === "" ? "" : Number(r.pct) })) : [],
  });
}

export function newRate(patch: Partial<RateDraft> = {}): RateDraft {
  return { id: "", name: "", pct: "", category: "standard", code: "", label: "", scope: "both", authority: "", exemptReason: "", validFrom: "", validTo: "", active: true, ...patch };
}

/** The saved rates as the screen shows them: the usual rate first, then the highest percentage. */
export function rateDraftsOf(rows: Array<Record<string, unknown>>): RateDraft[] {
  return rows
    .map((r) => {
      const c = taxCodeOf(r);
      const name = String(r.name ?? "");
      return { usual: r.isDefault === true, pctNo: Number(r.rate) || 0, draft: newRate({ id: String(r.id ?? ""), name, pct: String(Number(r.rate) || 0), ...c, code: c.code === name ? "" : c.code, active: r.isActive !== false }) };
    })
    .sort((a, b) => Number(b.usual) - Number(a.usual) || b.pctNo - a.pctNo || a.draft.name.localeCompare(b.draft.name))
    .map((r) => r.draft);
}

/** A saved draft ("Save for later") read back: the rate list when it has one. */
export function draftRatesOf(json: string): RateDraft[] | null {
  try {
    const list = obj(JSON.parse(json || "{}")).rateList;
    if (!Array.isArray(list)) return null;
    return list.slice(0, MAX_RATES).map(obj).map((r) => newRate({
      id: str(r.id), name: str(r.name), pct: r.pct == null ? "" : String(r.pct), code: str(r.code), label: str(r.label), authority: str(r.authority), exemptReason: str(r.exemptReason),
      validFrom: str(r.validFrom), validTo: str(r.validTo), active: r.active !== false,
      category: TAX_CATEGORIES.includes(r.category as TaxCategory) ? (r.category as TaxCategory) : "standard",
      scope: r.scope === "sales" || r.scope === "purchases" ? r.scope : "both",
    }));
  } catch {
    return null;
  }
}

/** The form a saved draft opens with. A draft from before Fix 954 has no rate list: its rates join the company's own. */
export function formOfDraft(json: string, base: TaxForm): TaxForm {
  const setup = { ...generalDraftOf(json), countryName: base.setup.countryName, countryCode: base.setup.countryCode };
  const known = new Set(base.rates.map((r) => r.id));
  const list = draftRatesOf(json);
  if (list) return { setup: { ...setup, rates: [] }, rates: list.map((r) => ({ ...r, id: known.has(r.id) ? r.id : "" })) };
  const rates = [...base.rates];
  for (const r of [...setup.rates].reverse().concat({ name: "", pct: setup.defaultRatePct })) {
    if (r.pct.trim() === "") continue;
    const i = rates.findIndex((x) => x.active && Number(x.pct) === Number(r.pct));
    const row = i >= 0 ? rates.splice(i, 1)[0] : newRate({ name: r.name || `${setup.taxName}@${r.pct}%`, pct: r.pct, category: Number(r.pct) > 0 ? "standard" : "zero" });
    if (Number(r.pct) > 0) rates.unshift(row); else rates.push(row);
  }
  return { setup: { ...setup, rates: [] }, rates };
}

/** What "Save for later" keeps. */
export const draftTextOf = (f: TaxForm) => JSON.stringify({ ...(JSON.parse(generalJsonOf({ ...f.setup, rates: [] })) as Record<string, unknown>), rateList: f.rates });

export const activeRates = (rates: RateDraft[]) => rates.filter((r) => r.active);
export const usualRate = (f: TaxForm): RateDraft | undefined => activeRates(f.rates)[0];

/** What is sent to the server: the setup with the usual rate taken from the list, the whole list and the rates taken out of it. */
export function formPayload(f: TaxForm, saved: RateDraft[]): Record<string, unknown> {
  const setup = JSON.parse(generalJsonOf({ ...f.setup, defaultRatePct: usualRate(f)?.pct ?? f.setup.defaultRatePct, rates: [] })) as Record<string, unknown>;
  const kept = new Set(f.rates.map((r) => r.id).filter(Boolean));
  // Fix 956: a rate taken out of the list or switched off leaves the extra taxes that went on it
  const codes = taxedCodes(f);
  for (const x of (setup.extras ?? []) as Array<{ rates?: string[] }>) if (x.rates) x.rates = x.rates.filter((c) => codes.some((t) => same(t, c)));
  return { ...setup, rateList: f.rates, removedRates: saved.filter((r) => !kept.has(r.id)).map((r) => r.id) };
}

// ---------------------------------------------------------------------------------------------------------------- the patterns

export type PatternId = "none" | "one" | "levies" | "two" | "goods" | "sales";
export const PATTERNS: ReadonlyArray<{ id: PatternId; title: string; note: string }> = [
  { id: "none", title: "No tax", note: "No tax on any document" },
  { id: "one", title: "One tax", note: "For example VAT, with a normal and a reduced rate" },
  { id: "levies", title: "Tax and levies", note: "A main tax plus small levies on the same price" },
  { id: "two", title: "Two taxes side by side", note: "For example a national and a regional tax" },
  { id: "goods", title: "Tax on some goods", note: "A main tax plus an amount per unit, for example on drinks" },
  { id: "sales", title: "Sales tax, not claimed back", note: "The tax on purchases stays in the cost" },
];

export function patternOf(d: GeneralTaxDraft): PatternId {
  if (!d.taxOn) return "none";
  if (d.extras.length && d.extras.every((x) => x.rates)) return "goods";
  if (d.extras.length === 1) return "two";
  if (d.extras.length > 1) return "levies";
  return d.inputRecovery === "no" ? "sales" : "one";
}

const extra = (name: string, value: string): ExtraDraft => ({ name, kind: "percent", value, compound: false, scope: "both", output: "", input: "", rates: null });

/**
 * Puts a pattern into the form. A company that already has a rate keeps its own names and rates; only the shape changes (more taxes,
 * what is claimed back). An empty company gets sample names and, with `samples`, sample figures to change.
 */
export function applyPattern(f: TaxForm, id: PatternId, samples: boolean): TaxForm {
  const d = f.setup;
  if (id === "none") return { ...f, setup: { ...d, taxOn: false } };
  const own = f.rates.some((r) => Number(r.pct) > 0) && !isSample(f);
  const pct = (v: string) => (samples ? v : "");
  const names: Record<Exclude<PatternId, "none">, string> = { one: "VAT", levies: "VAT", two: "GST", goods: "VAT", sales: "Sales tax" };
  const setup: GeneralTaxDraft = {
    ...d,
    taxOn: true,
    taxName: own ? d.taxName : names[id],
    parts: [],
    extras: id === "levies" ? (own && d.extras.length > 1 ? d.extras : [extra("Health levy", pct("2.5")), extra("Education levy", pct("2.5"))])
      : id === "two" ? (own && d.extras.length ? d.extras.slice(0, 1).map((x) => ({ ...x, rates: null })) : [extra("Regional tax", pct("7"))])
      : id === "goods" ? (own && patternOf(d) === "goods" ? d.extras : [{ ...extra("Excise", pct("0.75")), kind: "fixed", rates: own ? [] : ["Drinks"] }])
        : [],
    inputRecovery: id === "sales" ? "no" : d.inputRecovery === "no" ? "yes" : d.inputRecovery,
  };
  if (setup.extras.length || setup.inputRecovery === "no") setup.reverseCharge = false;
  if (own) return { ...f, setup };
  const sample: Record<Exclude<PatternId, "none">, RateDraft[]> = {
    one: [newRate({ name: "Standard", pct: "16" }), newRate({ name: "Reduced", pct: "8", category: "reduced" }), zero("Zero-rated", "zero"), zero("Exempt", "exempt")],
    levies: [newRate({ name: "Standard", pct: "15" }), zero("Zero-rated", "zero"), zero("Exempt", "exempt")],
    two: [newRate({ name: "Standard", pct: "5" }), zero("Zero-rated", "zero"), zero("Exempt", "exempt")],
    goods: [newRate({ name: "Standard", pct: "16" }), newRate({ name: "Drinks", pct: "16" }), zero("Exempt", "exempt")],
    sales: [newRate({ name: "Usual", pct: "8" }), zero("Not taxed", "exempt")],
  };
  // saved 0% rates of this company stay (their documents point to them); a sample of the same kind is not added twice
  const kept = f.rates.filter((r) => r.id);
  const rates = [...sample[id].filter((s) => !kept.some((k) => k.active && Number(k.pct) === Number(s.pct) && k.category === s.category)), ...kept];
  return { setup, rates: samples ? rates : f.rates };
}

/** Fix 957: the next tax kept back: the first one gets a sample name, its percent is typed by the person. */
export const newWht = (list: readonly WhtDraft[]): WhtDraft => ({ id: freeWhtId("", list.map((w) => w.id)), name: list.length ? "" : "Withholding tax", pct: "", base: "net", scope: "both", asset: "", liability: "" });

const zero = (name: string, category: TaxCategory) => newRate({ name, pct: "0", category });

/** True while no saved rate above 0% exists: the figures on the screen are the samples of a pattern. */
export const isSample = (f: TaxForm) => !f.rates.some((r) => r.id && Number(r.pct) > 0);

// ------------------------------------------------------------------------------------------------------------ messages per box

export type Section = "basics" | "rates" | "extra" | "buy" | "wht" | "ret" | "adv";
/** `path` = the box (data-path); `empty` = nothing typed yet: shown only after "Review and activate" was pressed. */
export type Problem = { section: Section; path: string; text: string; empty?: boolean };

const WORD = /^[\p{L}\p{N}][\p{L}\p{N} .&/()'-]*$/u;
const decimals = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d === n;

function nameProblem(value: string, max: number, what: string): { text: string; empty?: boolean } | null {
  const v = value.trim();
  if (!v) return { text: `Type ${what}.`, empty: true };
  if (v.length > max) return { text: `Up to ${max} letters.` };
  if (!WORD.test(v)) return { text: "Use letters and numbers." };
  return null;
}

export const EXTRAS_WITH_REVERSE = "This does not work together with more taxes yet. Turn one of them off.";
export const REVERSE_WITH_NO_CLAIM = "This needs tax that you can claim back. Turn one of them off.";

export function formProblems(f: TaxForm): Problem[] {
  const d = f.setup;
  const out: Problem[] = [];
  const add = (section: Section, path: string, p: { text: string; empty?: boolean } | null) => { if (p) out.push({ section, path, ...p }); };
  // Fix 957: the taxes kept back work also without a tax of the company's own
  d.withholding.forEach((w, i) => {
    const at = `withholding.${i}`;
    add("wht", `${at}.name`, nameProblem(w.name, 30, "a name") ?? (d.withholding.some((x, j) => j < i && same(x.name, w.name)) ? { text: `The name ${w.name.trim()} is already used.` } : null));
    const v = Number(w.pct);
    if (w.pct.trim() === "") add("wht", `${at}.pct`, { text: "Type the percent.", empty: true });
    else if (!Number.isFinite(v) || v <= 0 || v > 100) add("wht", `${at}.pct`, { text: "Above 0, up to 100." });
    else if (!decimals(v, 4)) add("wht", `${at}.pct`, { text: "Up to 4 decimals." });
  });
  const used = new Map<string, string>();
  const wht = withholdingAccountsOf(accountSetup(d).withholding);
  if (!d.taxOn) {
    for (const a of wht) {
      if (used.has(a.code.toUpperCase())) add("wht", "whtAccounts", { text: `Account ${a.code} is chosen for both ${used.get(a.code.toUpperCase())} and ${a.what}.` });
      used.set(a.code.toUpperCase(), a.what);
    }
    return out;
  }
  add("basics", "taxName", nameProblem(d.taxName, 20, "what the tax is called"));
  add("basics", "taxIdLabel", nameProblem(d.taxIdLabel, 30, "what your tax number is called"));

  const active = activeRates(f.rates);
  if (!active.length) add("rates", "rates", { text: "Add a rate." });
  const others = f.rates.map(codeRow);
  f.rates.forEach((r, i) => {
    if (!r.active) return;
    const at = `rates.${i}`;
    const n = r.name.trim();
    if (!n) add("rates", `${at}.name`, { text: "Type a name.", empty: true });
    else if (n.length > 50) add("rates", `${at}.name`, { text: "Up to 50 letters." });
    else if (f.rates.some((x, j) => j !== i && x.name.trim().toLowerCase() === n.toLowerCase())) add("rates", `${at}.name`, { text: `${n} is in the list twice.` });
    if (isTaxed(r.category)) {
      const v = Number(r.pct);
      if (r.pct.trim() === "") add("rates", `${at}.pct`, { text: "Type the percent.", empty: true });
      else if (!Number.isFinite(v) || v <= 0 || v > 100) add("rates", `${at}.pct`, { text: "Above 0, up to 100." });
      else if (!decimals(v, 4)) add("rates", `${at}.pct`, { text: "Up to 4 decimals." });
    }
    if (r === active[0] && !isTaxed(r.category)) add("rates", `${at}.category`, { text: "The first rate is used on new lines, so it must be above 0%." });
    if (n && !out.some((p) => p.path.startsWith(`${at}.`))) {
      const code = checkTaxCode(codeInput(r), { ...others[i], id: others[i].id }, others);
      if (!code.ok) add("rates", `${at}.more`, { text: code.reason });
    }
  });

  const taken = new Set([d.taxName.trim().toLowerCase(), ...d.parts.map((p) => p.name.trim().toLowerCase())]);
  d.extras.forEach((x, i) => {
    const at = `extras.${i}`;
    const p = nameProblem(x.name, 20, "a name");
    add("extra", `${at}.name`, p ?? (taken.has(x.name.trim().toLowerCase()) ? { text: `The name ${x.name.trim()} is already used.` } : null));
    taken.add(x.name.trim().toLowerCase());
    const v = Number(x.value);
    if (x.value.trim() === "") add("extra", `${at}.value`, { text: "Type a figure.", empty: true });
    else if (!Number.isFinite(v) || v <= 0 || (x.kind === "percent" && v > 100)) add("extra", `${at}.value`, { text: x.kind === "percent" ? "Above 0, up to 100." : "Above 0." });
    else if (!decimals(v, 4)) add("extra", `${at}.value`, { text: "Up to 4 decimals." });
    if (x.rates && !x.rates.some((c) => taxedCodes(f).some((t) => same(t, c)))) add("extra", `${at}.rates`, { text: "Tick at least one rate.", empty: true });
  });

  if (d.inputRecovery === "partial") {
    const v = Number(d.recoverPct);
    if (d.recoverPct.trim() === "") add("buy", "recoverPct", { text: "Type the part you claim back.", empty: true });
    else if (!Number.isFinite(v) || v <= 0 || v >= 100 || !decimals(v, 2)) add("buy", "recoverPct", { text: "Above 0 and below 100, up to 2 decimals." });
  }
  if (d.reverseCharge && d.extras.length) add("buy", "reverseCharge", { text: EXTRAS_WITH_REVERSE });
  else if (d.reverseCharge && d.inputRecovery === "no") add("buy", "reverseCharge", { text: REVERSE_WITH_NO_CLAIM });

  if (d.parts.length) {
    const seen = new Set<string>();
    let sum = 0;
    d.parts.forEach((p, i) => {
      const at = `parts.${i}`;
      const n = p.name.trim().toLowerCase();
      add("adv", `${at}.name`, nameProblem(p.name, 20, "a name") ?? (seen.has(n) ? { text: "Each part needs its own name." } : null));
      seen.add(n);
      const v = Number(p.sharePct);
      if (p.sharePct.trim() === "") add("adv", `${at}.sharePct`, { text: "Type the share.", empty: true });
      else if (!Number.isFinite(v) || v <= 0 || v >= 100 || !decimals(v, 2)) add("adv", `${at}.sharePct`, { text: "Above 0 and below 100." });
      sum += v || 0;
    });
    if (!out.some((p) => p.path.startsWith("parts.")) && Math.round(sum * 100) / 100 !== 100) add("adv", "parts", { text: `The shares must add up to 100. Now ${Math.round(sum * 100) / 100}.` });
  }
  // Fix 958: the tax return
  if (d.taxReturn) for (const p of returnProblems(d.taxReturn)) out.push({ section: "ret", ...p });
  const whtFrom = taxAccountsOf(accountSetup(d)).length;
  for (const [i, a] of [...taxAccountsOf(accountSetup(d)), ...wht].entries()) {
    const before = used.get(a.code.toUpperCase());
    if (before) add(i < whtFrom ? "adv" : "wht", i < whtFrom ? "accounts" : "whtAccounts", { text: `Account ${a.code} is chosen for both ${before} and ${a.what}.` });
    used.set(a.code.toUpperCase(), a.what);
  }
  const pay = d.taxReturn && used.get(d.taxReturn.account.toUpperCase());
  if (pay) out.push({ section: "ret", path: "taxReturn.account", text: `Account ${d.taxReturn!.account} is already chosen for ${pay}.` });
  return out;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Fix 956: the short codes of the active rates above 0% (what an extra tax can go on), one per code. */
export const taxedCodes = (f: TaxForm): string[] => activeRates(f.rates).filter((r) => isTaxed(r.category) && rateCode(r)).map(rateCode).filter((c, i, list) => list.findIndex((x) => same(x, c)) === i);

/** Fix 956: ticks or unticks a rate of an extra tax. Every rate ticked = every taxed rate, also those added later. */
export function tickExtraRate(f: TaxForm, x: ExtraDraft, code: string, on: boolean): string[] | null {
  const all = taxedCodes(f);
  const now = x.rates ?? all;
  const next = all.filter((c) => (same(c, code) ? on : now.some((n) => same(n, c))));
  return next.length === all.length ? null : next;
}

/** Fix 956: one rate changed in the form. An extra tax that goes on it follows its new short code. */
export function changeRate(f: TaxForm, i: number, patch: Partial<RateDraft>): TaxForm {
  const old = rateCode(f.rates[i]);
  const rates = f.rates.map((r, j) => (j === i ? { ...r, ...patch } : r));
  const now = rateCode(rates[i]);
  if (!old || old === now || rates.some((r) => r.active && same(rateCode(r), old))) return { ...f, rates };
  return { rates, setup: { ...f.setup, extras: f.setup.extras.map((x) => (x.rates ? { ...x, rates: x.rates.map((c) => (same(c, old) ? now : c)) } : x)) } };
}

/** Fix 956, server side: every rate named by an extra tax is an active rate above 0% of the list. "" = all right. */
export function extraRatesProblem(extras: GeneralTax["extras"], list: Array<{ code: string; rate: number; active: boolean }>): string {
  for (const x of extras) {
    const wrong = x.rates?.find((c) => !list.some((r) => r.active && r.rate > 0 && same(r.code, c)));
    if (wrong) return `${x.name} goes on the rate ${wrong}, which is not an active rate above 0% in the list. Tick its rates again.`;
  }
  return "";
}

/** The draft with every account filled in (its own choice, else the suggested one). */
export function accountSetup(d: GeneralTaxDraft) {
  return {
    taxName: d.taxName,
    parts: d.parts.map((p, i) => ({ name: p.name, sharePct: Number(p.sharePct) || 0, output: p.output || GEN_PART_ACCOUNTS[i]?.output, input: p.input || GEN_PART_ACCOUNTS[i]?.input })),
    extras: d.extras.map((x, i) => ({ name: x.name || `tax ${i + 1}`, kind: x.kind, value: Number(x.value) || 0, compound: x.compound, scope: x.scope, output: x.output || GEN_EXTRA_ACCOUNTS[i].output, input: x.input || GEN_EXTRA_ACCOUNTS[i].input })),
    withholding: d.withholding.map((w, i) => ({ name: w.name.trim() || `tax kept back ${i + 1}`, scope: w.scope, asset: w.asset || whtAccounts(w, i).asset, liability: w.liability || whtAccounts(w, i).liability })),
  };
}

/** Fix 957: the suggested accounts of a tax kept back (they follow its id, so removing another one does not move them). */
export const whtAccounts = (w: Pick<WhtDraft, "id">, i: number) => GEN_WHT_ACCOUNTS[Number(w.id.slice(1)) - 1] ?? GEN_WHT_ACCOUNTS[i];

/** Fix 958: the tax accounts a box of the return can show on its own, with what they are for (only when there is more than one). */
export function returnAccounts(d: GeneralTaxDraft): Array<{ code: string; side: "output" | "input"; what: string }> {
  const s = accountSetup(d);
  const tax = d.taxName.trim() || "Tax";
  if (!s.parts.length && !s.extras.length) return [];
  const main = s.parts.length ? partAccountsOf(s).flatMap((a, i) => [{ code: a.output, side: "output" as const, what: s.parts[i].name || `Part ${i + 1}` }, { code: a.input, side: "input" as const, what: s.parts[i].name || `Part ${i + 1}` }])
    : [{ code: GEN_PART_ACCOUNTS[0].output, side: "output" as const, what: tax }, { code: GEN_PART_ACCOUNTS[0].input, side: "input" as const, what: tax }];
  return [...main, ...s.extras.flatMap((x) => [{ code: x.output, side: "output" as const, what: x.name }, { code: x.input, side: "input" as const, what: x.name }])];
}

/** Fix 958: a first return for this setup: every 3 months, due 30 days later, starting with the period before today's. */
export function newReturn(f: TaxForm, today: string): GeneralReturn {
  const base = { months: 3, startMonth: 1, dueDays: 30, whole: false, account: f.setup.taxReturn?.account || RETURN_ACCOUNT };
  return { ...base, since: periodOf(base, addDays(periodOf(base, today).from, -1)).from, ...returnBoxes(f) };
}

/** Fix 958: the usual boxes for the taxes and rates that are typed now. */
export function returnBoxes(f: TaxForm) {
  const d = f.setup;
  const s = accountSetup(d);
  return usualBoxes({
    taxName: d.taxName.trim() || "Tax", kinds: new Set(activeRates(f.rates).map((r) => r.category)), claims: d.inputRecovery !== "no", reverseCharge: d.reverseCharge,
    extras: s.extras, main: GEN_PART_ACCOUNTS[0], split: s.parts.length > 0,
  });
}

/** Fix 958: "Every 3 months, 4 boxes". */
export const RETURN_EVERY: Record<number, string> = { 1: "Every month", 2: "Every 2 months", 3: "Every 3 months", 4: "Every 4 months", 6: "Every 6 months", 12: "Every year" };

export type ChartAccount = { code: string; name: string; type: string; reportGroup?: string };
export const TAX_GROUP = { output: { type: "LIABILITY", group: "liability.current.tax" }, input: { type: "ASSET", group: "asset.current.tax" } } as const;

/** The accounts of the chart that may hold a tax on sales (output) or a tax to claim back (input). */
export const taxChartAccounts = (chart: ChartAccount[], side: "output" | "input") =>
  chart.filter((a) => a.type.toUpperCase() === TAX_GROUP[side].type && a.reportGroup === TAX_GROUP[side].group);

/** `code`, or the next free code when the chart uses `code` for something else (a loan, a bank ...). */
export function freeTaxCode(code: string, chart: ChartAccount[], side: "output" | "input", taken: ReadonlySet<string> = new Set()): string {
  const ok = (c: string) => {
    if (taken.has(c)) return false;
    const a = chart.find((x) => x.code === c);
    return !a || taxChartAccounts([a], side).length > 0;
  };
  if (ok(code)) return code;
  for (let n = Number(code) + 1; n < Number(code) + 500; n += 1) if (ok(String(n)) && !chart.some((x) => x.code === String(n))) return String(n);
  return code;
}

/** Fills the accounts of a new extra tax or part that nobody chose, so a code used by something else is never sent. */
export function withFreeAccounts(d: GeneralTaxDraft, chart: ChartAccount[]): GeneralTaxDraft {
  if (!chart.length) return d;
  const taken = new Set<string>([GEN_PART_ACCOUNTS[0].output, GEN_PART_ACCOUNTS[0].input, ...[...d.parts.slice(1), ...d.extras].flatMap((x) => [x.output, x.input]), ...d.withholding.flatMap((w) => [w.asset, w.liability])].filter(Boolean));
  const pick = (own: string, suggested: string, side: "output" | "input") => {
    if (own) return own;
    const code = freeTaxCode(suggested, chart, side, taken);
    taken.add(code);
    return code === suggested ? "" : code;
  };
  return {
    ...d,
    parts: d.parts.map((p, i) => (i === 0 ? p : { ...p, output: pick(p.output, GEN_PART_ACCOUNTS[i].output, "output"), input: pick(p.input, GEN_PART_ACCOUNTS[i].input, "input") })),
    extras: d.extras.map((x, i) => ({ ...x, output: pick(x.output, GEN_EXTRA_ACCOUNTS[i].output, "output"), input: pick(x.input, GEN_EXTRA_ACCOUNTS[i].input, "input") })),
    withholding: d.withholding.map((w, i) => ({ ...w, asset: pick(w.asset, whtAccounts(w, i).asset, "input"), liability: pick(w.liability, whtAccounts(w, i).liability, "output") })),
  };
}

// -------------------------------------------------------------------------------------------------------- the rate list, checked

/** A code nobody typed is the name of the rate (at most 20 letters). */
export const rateCode = (r: Pick<RateDraft, "code" | "name">) => r.code.trim() || r.name.trim().slice(0, 20).trim();
const ratePct = (r: RateDraft) => (isTaxed(r.category) ? Number(r.pct) : 0);
const codeInput = (r: RateDraft) => ({ ...r, code: rateCode(r), exemptReason: isTaxed(r.category) ? "" : r.exemptReason }) as Record<string, unknown>;
const codeRow = (r: RateDraft, i: number): TaxCodeRow => ({ id: r.id || `new-${i}`, name: r.name.trim(), rate: ratePct(r), isActive: r.active, code: rateCode(r), label: r.label, category: r.category, scope: r.scope, authority: r.authority, exemptReason: r.exemptReason, validFrom: r.validFrom, validTo: r.validTo });

export type CheckedRate = { id: string; name: string; rate: number; active: boolean; usual: boolean; code: string; label: string; category: TaxCategory; scope: TaxScope; authority: string; exemptReason: string; validFrom: string; validTo: string };

/** Server side: the rate list sent by the screen, or one plain reason. `known` = ids of the saved rates. */
export function checkRateList(raw: unknown, known: ReadonlySet<string>): { ok: true; value: CheckedRate[] } | { ok: false; error: string } {
  const list = draftRatesOf(JSON.stringify({ rateList: raw }));
  if (!list || !Array.isArray(raw)) return { ok: false, error: "The rate list could not be read." };
  if (raw.length > MAX_RATES) return { ok: false, error: `Up to ${MAX_RATES} rates.` };
  const seen = new Set<string>();
  for (const r of list) {
    if (r.id && (!known.has(r.id) || seen.has(r.id))) return { ok: false, error: "A rate in the list is not one of this company. Open Settings again." };
    if (r.id) seen.add(r.id);
  }
  const names = new Set<string>();
  for (const r of list) {
    const n = r.name.trim();
    const v = Number(r.pct);
    if (!n || n.length > 50) return { ok: false, error: "Each rate needs a name of up to 50 letters." };
    if (names.has(n.toLowerCase())) return { ok: false, error: `The rate ${n} is in the list twice.` };
    names.add(n.toLowerCase());
    if (isTaxed(r.category) && (r.pct.trim() === "" || !Number.isFinite(v) || v <= 0 || v > 100 || !decimals(v, 4))) return { ok: false, error: `${n}: the rate must be above 0 and up to 100%, with up to 4 decimals.` };
  }
  const usual = activeRates(list)[0];
  if (!usual) return { ok: false, error: "Add a rate." };
  if (!isTaxed(usual.category)) return { ok: false, error: "The first rate is used on new lines, so it must be above 0%." };
  const rows = list.map(codeRow);
  const value: CheckedRate[] = [];
  for (const [i, r] of list.entries()) {
    const c = checkTaxCode(codeInput(r), rows[i], rows);
    if (!c.ok) return { ok: false, error: `${rows[i].name}: ${c.reason}` };
    value.push({ id: r.id, name: rows[i].name, rate: rows[i].rate, active: r.active, usual: r === usual, ...c.value });
  }
  return { ok: true, value };
}

// ------------------------------------------------------------------------------------------------------ summaries and changes

const pctText = (v: string | number) => `${Number(v) || 0}%`;
const claimText = (d: GeneralTaxDraft) => ({ yes: "Claimed back in full", no: "Not claimed back", bill: "Decided on each bill", partial: `${Number(d.recoverPct) || 0}% claimed back` })[d.inputRecovery];
const extraText = (x: ExtraDraft) => `${x.name.trim() || "New tax"} ${x.kind === "fixed" ? `${Number(x.value) || 0} a unit` : pctText(x.value)}`;

export function formSummaries(f: TaxForm): Record<Section, string> {
  const d = f.setup;
  const pcts = [...new Set(activeRates(f.rates).map((r) => pctText(ratePct(r))))];
  return {
    basics: d.taxOn ? `${d.taxName.trim() || "Tax"}, prices ${d.pricesIncl ? "with the tax inside" : "before tax"}` : "No tax",
    rates: pcts.join(", ") || "None",
    extra: d.extras.length ? d.extras.map(extraText).join(", ") : "None",
    wht: d.withholding.length ? d.withholding.map((w) => `${w.name.trim() || "New tax"} ${pctText(w.pct)}`).join(", ") : "Not used",
    buy: claimText(d) + (d.reverseCharge ? ", reverse charge" : ""),
    ret: d.taxReturn ? `${RETURN_EVERY[d.taxReturn.months] ?? "?"}, ${d.taxReturn.boxes.length} ${d.taxReturn.boxes.length === 1 ? "box" : "boxes"}` : "Not used",
    adv: d.parts.length ? `Split: ${d.parts.map((p) => p.name.trim() || "?").join(" + ")}` : "Accounts, split of the tax",
  };
}

export const WHT_BASE_WORD = { net: "the price before tax", total: "the total with tax", tax: "the tax alone" } as const;
export const WHT_SCOPE_WORD = { both: "customers and vendors", sales: "customers only", purchases: "vendors only" } as const;
const SCOPE_WORD = { both: "sales and purchases", sales: "sales only", purchases: "purchases only" } as const;

/** What was changed, in plain words with the old and the new value (the list before "Activate"). */
export function formChanges(from: TaxForm, to: TaxForm): string[] {
  const a = from.setup;
  const b = to.setup;
  const out: string[] = [];
  const was = (what: string, x: string, y: string) => { if (x !== y) out.push(`${what}: ${x || "-"} → ${y || "-"}`); };
  if (a.taxOn !== b.taxOn) out.push(b.taxOn ? "Tax: switched on" : "Tax: switched off");
  // Fix 957: taxes kept back from a payment, found by their id
  const kept = (w: WhtDraft) => `${w.name.trim() || "New tax"} ${pctText(w.pct)} of ${WHT_BASE_WORD[w.base]}, ${WHT_SCOPE_WORD[w.scope]}`;
  for (const w of b.withholding) {
    const o = a.withholding.find((x) => x.id === w.id);
    if (!o) out.push(`New tax kept back: ${kept(w)}`);
    else was("Tax kept back", kept(o), kept(w));
  }
  for (const o of a.withholding) if (!b.withholding.some((w) => w.id === o.id)) out.push(`Tax kept back removed: ${kept(o)}`);
  const whtCodes = (d: GeneralTaxDraft) => accountSetup(d).withholding.map((w) => `${w.asset}/${w.liability}`).join(" ");
  if (a.withholding.length === b.withholding.length && whtCodes(a) !== whtCodes(b)) out.push("Accounts of the taxes kept back");
  if (!b.taxOn) return out;
  if (!a.taxOn) out.push(`The tax is called ${b.taxName.trim()}`);
  else was("Name of the tax", a.taxName.trim(), b.taxName.trim());
  was("Name of your tax number", a.taxIdLabel.trim(), b.taxIdLabel.trim());
  was("You type prices", a.pricesIncl ? "with the tax inside" : "before tax", b.pricesIncl ? "with the tax inside" : "before tax");

  const usualA = a.taxOn ? usualRate(from) : undefined;
  const usualB = usualRate(to);
  const rateText = (r: RateDraft) => `${r.name.trim() || "New rate"} ${pctText(ratePct(r))}`;
  if (usualB && (!usualA || usualA.id !== usualB.id || !usualB.id)) out.push(`Rate on new lines: ${usualA ? `${rateText(usualA)} → ` : ""}${rateText(usualB)}`);
  for (const r of to.rates) {
    const o = r.id ? from.rates.find((x) => x.id === r.id) : undefined;
    if (!o) { if (r !== usualB) out.push(`New rate: ${rateText(r)}${r.name.trim() === KIND_LABEL[r.category] ? "" : `, ${KIND_LABEL[r.category]}`}`); continue; }
    if (o.active !== r.active) { out.push(`Rate ${rateText(r)}: switched ${r.active ? "on" : "off"}`); continue; }
    if (rateText(o) !== rateText(r)) out.push(`Rate: ${rateText(o)} → ${rateText(r)}`);
    was(`Kind of ${rateText(r)}`, KIND_LABEL[o.category], KIND_LABEL[r.category]);
    if ((["code", "label", "scope", "authority", "exemptReason", "validFrom", "validTo"] as const).some((k) => o[k].trim() !== r[k].trim())) out.push(`Details of ${rateText(r)}`);
  }
  for (const o of from.rates) if (!to.rates.some((r) => r.id === o.id)) out.push(`Rate removed: ${rateText(o)}`);

  const one = (x: ExtraDraft) => `${extraText(x)}${x.compound && x.kind === "percent" ? " on the price and the taxes before it" : ""}, ${SCOPE_WORD[x.scope]}${x.rates ? `, only on ${x.rates.join(", ") || "no rate"}` : ""}`;
  const pairs = Math.max(a.taxOn ? a.extras.length : 0, b.extras.length);
  for (let i = 0; i < pairs; i += 1) {
    const x = a.taxOn ? a.extras[i] : undefined;
    const y = b.extras[i];
    if (x && y) was("More taxes", one(x), one(y));
    else if (y) out.push(`New tax: ${one(y)}`);
    else if (x) out.push(`Tax removed: ${extraText(x)}`);
  }
  if (a.taxOn) was("Tax on supplier bills", claimText(a), claimText(b));
  else out.push(`Tax on supplier bills: ${claimText(b)}`);
  if (a.reverseCharge !== b.reverseCharge) out.push(`Reverse charge: ${b.reverseCharge ? "allowed" : "not allowed"}`);
  const partText = (d: GeneralTaxDraft) => (d.parts.length ? d.parts.map((p) => `${p.name.trim()} ${pctText(p.sharePct)}`).join(" + ") : "one tax");
  was("Split of the tax", partText(a), partText(b));
  const codes = (d: GeneralTaxDraft) => { const s = accountSetup(d); return [...s.parts.slice(1), ...s.extras].map((x) => `${x.output}/${x.input}`).join(" "); };
  if (a.taxOn && a.extras.length === b.extras.length && a.parts.length === b.parts.length && codes(a) !== codes(b)) out.push("Accounts of the taxes");
  // Fix 958: the tax return
  const x = a.taxReturn;
  const y = b.taxReturn;
  if (!x !== !y) out.push(y ? `Tax return: ${RETURN_EVERY[y.months].toLowerCase()}, ${y.boxes.length} boxes` : "Tax return: not used any more");
  else if (x && y) {
    was("Tax return is sent", RETURN_EVERY[x.months], RETURN_EVERY[y.months]);
    if (x.startMonth !== y.startMonth || x.since !== y.since) out.push("Dates of the tax return");
    was("Tax return is due, days after the period", String(x.dueDays), String(y.dueDays));
    was("Figures of the tax return", x.whole ? "whole numbers" : "with decimals", y.whole ? "whole numbers" : "with decimals");
    was("Account of the tax to pay", x.account, y.account);
    was("Box with the amount to pay", x.payBox, y.payBox);
    const all = [...returnAccounts(a), ...returnAccounts(b)];
    const line = (r: GeneralReturn, i: number) => { const v = r.boxes[i]; return v ? `${v.no} ${v.text} (${v.src === "calc" ? v.calc : sourceText(v.src, all)})` : ""; };
    for (let i = 0; i < Math.max(x.boxes.length, y.boxes.length); i += 1) was(`Box ${(y.boxes[i] ?? x.boxes[i]).no}`, line(x, i), line(y, i));
  }
  return out;
}

/** Fix 688 rule: who may edit the tax tab but is no administrator may change the rate list only. */
export const sameSetup = (a: Record<string, unknown>, b: Record<string, unknown>) => {
  const plain = (o: Record<string, unknown>) => JSON.stringify(JSON.parse(generalJsonOf({ ...generalDraftOf(JSON.stringify(o)), defaultRatePct: "0", rates: [] })), (_k, v) => (v === "" ? undefined : v));
  return plain(a) === plain(b);
};
