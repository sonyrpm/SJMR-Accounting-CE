import { money, moneyDecimals, moneyHalfUnit } from "@/lib/money";

/** Default round-off account (ROUND OFF expense). Fix 404: the policy may name another income or expense account. */
export const ROUND_OFF_ACCOUNT = "11046";

/** An account code the policy may hold; anything else falls back to the default account. */
export function roundOffAccountCode(raw: unknown): string {
  const code = String(raw ?? "").trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/.test(code) ? code : ROUND_OFF_ACCOUNT;
}

/** Fix 412: short names of the row that shows the total before the round off (it used to wrap on two lines). A custom name cannot be longer than these, so English and Arabic together stay on one line. */
export const BEFORE_ROUND_LABEL = "Before Round Off";
export const BEFORE_ROUND_LABEL_AR = "قبل التقريب";

/** The printed name: English, Arabic, or both on one line. Same rule as the invoice language. */
export function beforeRoundCaption(policy: { beforeLabel: string; beforeLabelAr: string }, lang: unknown): string {
  const mode = String(lang || "");
  if (mode === "en") return policy.beforeLabel;
  if (mode === "ar") return policy.beforeLabelAr;
  return `${policy.beforeLabel} / ${policy.beforeLabelAr}`;
}

export const ROUND_INCREMENTS = [0.25, 0.5, 1] as const;

export type RoundMethod = "OFF" | "MANUAL" | "NORMAL" | "DOWN" | "UP";
export type AutoMethod = "NORMAL" | "DOWN" | "UP";
export type AppliedBy = "AUTO_DEFAULT" | "DOCUMENT_CHOICE" | "NONE";
export type RoundSideName = "sales" | "purchases";

export type RoundSidePolicy = {
  enabled: boolean;
  auto: boolean;
  allowDocument: boolean;
  method: Exclude<RoundMethod, "OFF">;
  allowedMethods: Array<Exclude<RoundMethod, "OFF">>;
  increment: number;
  allowedIncrements: number[];
  allowMethodChange: boolean;
  allowManual: boolean;
};

export type RoundOffPolicy = {
  master: boolean;
  sales: RoundSidePolicy;
  purchases: RoundSidePolicy;
  maxManual: number;
  maxAuto: number;
  accountCode: string;
  showRow: boolean;
  showZero: boolean;
  negativeStyle: "minus" | "parentheses";
  label: string;
  labelAr: string;
  /** Fix 412: the printed 'before round off' row: shown or hidden, with a short name in English and Arabic. */
  showBefore: boolean;
  beforeLabel: string;
  beforeLabelAr: string;
  version: number;
};

export type RoundDecision = {
  enabled: boolean;
  appliedBy: AppliedBy;
  method: RoundMethod;
  increment: number | null;
  amount: number;
  before: number;
  final: number;
  accountCode: string;
};

export type RoundRequest = {
  enabled?: boolean;
  method?: string;
  increment?: number | null;
  amount?: number;
};

export type StoredRound = {
  enabled: boolean;
  appliedBy?: string;
  method: string;
  increment: number | null;
  amount: number;
  before: number | null;
  final: number;
  /** Fix 404: the account the document was posted with (kept when the saved round-off is kept). */
  accountCode?: string;
};

const METHODS: Array<Exclude<RoundMethod, "OFF">> = ["NORMAL", "DOWN", "UP", "MANUAL"];

function sideDefault(side: RoundSideName): RoundSidePolicy {
  if (side === "purchases") {
    return {
      enabled: true,
      auto: false,
      allowDocument: true,
      method: "MANUAL",
      allowedMethods: ["MANUAL"],
      increment: 1,
      allowedIncrements: [0.25, 0.5, 1],
      allowMethodChange: false,
      allowManual: true,
    };
  }
  return {
    enabled: true,
    auto: false,
    allowDocument: true,
    method: "NORMAL",
    allowedMethods: ["NORMAL", "DOWN", "UP", "MANUAL"],
    increment: 1,
    allowedIncrements: [0.25, 0.5, 1],
    allowMethodChange: false,
    allowManual: true,
  };
}

export function defaultRoundOffPolicy(): RoundOffPolicy {
  return {
    master: false,
    sales: sideDefault("sales"),
    purchases: sideDefault("purchases"),
    maxManual: 1,
    maxAuto: 1,
    accountCode: ROUND_OFF_ACCOUNT,
    showRow: true,
    showZero: false,
    negativeStyle: "minus",
    label: "Round Off",
    labelAr: "التقريب",
    showBefore: true,
    beforeLabel: BEFORE_ROUND_LABEL,
    beforeLabelAr: BEFORE_ROUND_LABEL_AR,
    version: 1,
  };
}

function asMethod(raw: unknown, fallback: Exclude<RoundMethod, "OFF">): Exclude<RoundMethod, "OFF"> {
  const text = String(raw || "").toUpperCase();
  return METHODS.includes(text as Exclude<RoundMethod, "OFF">) ? text as Exclude<RoundMethod, "OFF"> : fallback;
}

function asIncrements(raw: unknown, fallback: number[]): number[] {
  const source = Array.isArray(raw) ? raw : fallback;
  const picked = source
    .map((n) => money(n))
    .filter((n) => ROUND_INCREMENTS.some((ok) => Math.abs(ok - n) < 0.001));
  const unique = [...new Set(picked)];
  return unique.length ? unique : [...fallback];
}

function normalizeSide(raw: unknown, fallback: RoundSidePolicy): RoundSidePolicy {
  const row = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const allowedMethods = Array.isArray(row.allowedMethods)
    ? row.allowedMethods.map((item) => asMethod(item, fallback.method)).filter((item, index, list) => list.indexOf(item) === index)
    : [...fallback.allowedMethods];
  const methods = allowedMethods.length ? allowedMethods : [...fallback.allowedMethods];
  const method = methods.includes(asMethod(row.method, fallback.method)) ? asMethod(row.method, fallback.method) : methods[0];
  const allowedIncrements = asIncrements(row.allowedIncrements, fallback.allowedIncrements);
  const increment = allowedIncrements.some((n) => Math.abs(n - money(row.increment ?? fallback.increment)) < 0.001)
    ? money(row.increment ?? fallback.increment)
    : allowedIncrements[0];
  return {
    enabled: row.enabled === undefined ? fallback.enabled : row.enabled === true,
    auto: row.auto === true,
    allowDocument: row.allowDocument === undefined ? fallback.allowDocument : row.allowDocument === true,
    method,
    allowedMethods: methods,
    increment,
    allowedIncrements,
    allowMethodChange: row.allowMethodChange === true,
    allowManual: row.allowManual === undefined ? fallback.allowManual : row.allowManual === true,
  };
}

export function normalizeRoundOffPolicy(raw: unknown): RoundOffPolicy {
  const base = defaultRoundOffPolicy();
  let parsed: Record<string, unknown> = {};
  if (typeof raw === "string" && raw.trim()) {
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  } else if (raw && typeof raw === "object") {
    parsed = raw as Record<string, unknown>;
  }
  const maxManual = Math.min(1, Math.max(0.01, money(parsed.maxManual ?? base.maxManual)));
  const maxAuto = Math.min(1, Math.max(0.01, money(parsed.maxAuto ?? base.maxAuto)));
  return {
    master: parsed.master === true,
    sales: normalizeSide(parsed.sales, base.sales),
    purchases: normalizeSide(parsed.purchases, base.purchases),
    maxManual,
    maxAuto,
    accountCode: roundOffAccountCode(parsed.accountCode),
    showRow: parsed.showRow === undefined ? true : parsed.showRow === true,
    showZero: parsed.showZero === true,
    negativeStyle: parsed.negativeStyle === "parentheses" ? "parentheses" : "minus",
    label: String(parsed.label || base.label).trim().slice(0, 40) || base.label,
    labelAr: String(parsed.labelAr || base.labelAr).trim().slice(0, 40) || base.labelAr,
    showBefore: parsed.showBefore === undefined ? true : parsed.showBefore === true,
    beforeLabel: String(parsed.beforeLabel || base.beforeLabel).trim().slice(0, BEFORE_ROUND_LABEL.length) || base.beforeLabel,
    beforeLabelAr: String(parsed.beforeLabelAr || base.beforeLabelAr).trim().slice(0, BEFORE_ROUND_LABEL_AR.length) || base.beforeLabelAr,
    version: 1,
  };
}

export function validateRoundOffPolicy(policy: RoundOffPolicy): string {
  if (policy.maxManual <= 0 || policy.maxManual > 1.001) return "Manual round-off cannot exceed 1.00";
  if (policy.maxAuto <= 0 || policy.maxAuto > 1.001) return "Automatic round-off cannot exceed 1.00";
  if (roundOffAccountCode(policy.accountCode) !== policy.accountCode) return "Choose an income or expense account for round-off";
  for (const [name, side] of [["Sales", policy.sales], ["Purchase", policy.purchases]] as const) {
    if (!side.allowedMethods.length) return `${name} round-off needs at least one method`;
    if (!side.allowedMethods.includes(side.method)) return `${name} default method is not in the allowed list`;
    if (!side.allowedIncrements.length) return `${name} round-off needs an increment`;
    if (side.auto && side.method === "MANUAL") return `${name} automatic round-off cannot use Manual`;
    if (side.auto && !side.allowedMethods.some((method) => method !== "MANUAL")) {
      return `${name} automatic round-off needs Normal, Down or Up`;
    }
    if (side.method !== "MANUAL" && policy.maxAuto + 0.001 < money(side.increment / 2)) {
      return `${name} automatic limit is smaller than half the increment`;
    }
  }
  return "";
}

/** Nearest uses half up: 120.50 with increment 1.00 becomes 121.00. */
export function roundToIncrement(before: number, method: AutoMethod, increment: number): { amount: number; final: number } {
  const unit = 10 ** moneyDecimals();
  const bFils = Math.round(money(before) * unit);
  const incFils = Math.round(money(increment) * unit);
  if (incFils <= 0) throw new Error("Round-off increment is not valid");
  const units = bFils / incFils;
  let steps: number;
  if (method === "DOWN") steps = Math.floor(units);
  else if (method === "UP") steps = Math.ceil(units - 1e-9);
  else steps = Math.floor(units + 0.5);
  const final = money((steps * incFils) / unit);
  return { amount: money(final - money(before)), final };
}

export function allocateRoundOff(input: {
  originalR: number;
  originalBase: number;
  returnedBase: number;
  alreadyAllocated: number;
  finalSlice?: boolean;
}): number {
  const originalR = money(input.originalR);
  const originalBase = money(input.originalBase);
  const returnedBase = money(input.returnedBase);
  const already = money(input.alreadyAllocated);
  const remaining = money(originalR - already);
  if (Math.abs(originalR) <= moneyHalfUnit() || Math.abs(remaining) <= moneyHalfUnit()) return 0;
  if (returnedBase <= moneyHalfUnit() && !input.finalSlice) return 0;
  if (input.finalSlice || (originalBase > moneyHalfUnit() && returnedBase >= originalBase - moneyHalfUnit())) return remaining;
  if (originalBase <= moneyHalfUnit()) return 0;
  let share = money((originalR * returnedBase) / originalBase);
  if (Math.abs(share) > Math.abs(remaining) + 0.0001) share = remaining;
  if ((remaining > 0 && share < 0) || (remaining < 0 && share > 0)) share = 0;
  return money(share);
}

export function shareForReturn(originalR: number, originalFinal: number, returnedAmount: number, alreadyAmount: number, alreadyR: number): number {
  if (Math.abs(money(originalR)) <= moneyHalfUnit() || money(originalFinal) <= moneyHalfUnit()) return 0;
  const remainingFinal = money(originalFinal - alreadyAmount);
  const finalSlice = money(returnedAmount) >= remainingFinal - moneyHalfUnit();
  return allocateRoundOff({
    originalR,
    originalBase: originalFinal,
    returnedBase: returnedAmount,
    alreadyAllocated: alreadyR,
    finalSlice,
  });
}

function filsOk(raw: number) {
  const unit = 10 ** moneyDecimals();
  return Number.isFinite(raw) && Math.abs(raw * unit - Math.round(raw * unit)) < 0.02;
}

function pack(before: number, enabled: boolean, method: RoundMethod, increment: number | null, amount: number, appliedBy: AppliedBy, accountCode: string): RoundDecision {
  const r = enabled ? money(amount) : 0;
  const final = money(before + r);
  if (final < -0.0001) throw new Error("Round-off would make the total negative");
  return {
    enabled,
    appliedBy: enabled ? appliedBy : "NONE",
    method: enabled ? method : "OFF",
    increment: enabled && method !== "MANUAL" && method !== "OFF" ? increment : null,
    amount: r,
    before,
    final: enabled ? final : before,
    accountCode,
  };
}

function fromStored(before: number, existing: StoredRound, accountCode: string): RoundDecision {
  const method = asMethod(existing.method, "NORMAL");
  const applied = existing.appliedBy === "AUTO_DEFAULT" ? "AUTO_DEFAULT" : existing.enabled ? "DOCUMENT_CHOICE" : "NONE";
  return pack(before, existing.enabled && Math.abs(money(existing.amount)) >= 0, existing.enabled ? (String(existing.method || "OFF").toUpperCase() === "OFF" ? "OFF" : method) : "OFF", existing.increment, existing.amount, applied as AppliedBy, existing.accountCode ? roundOffAccountCode(existing.accountCode) : accountCode);
}

function sameStored(before: number, request: RoundRequest, existing: StoredRound) {
  const exBefore = existing.before == null ? money(existing.final - existing.amount) : money(existing.before);
  if (Math.abs(exBefore - before) > 0.001) return false;
  const asked = request.enabled === true;
  if (asked !== existing.enabled) return false;
  if (!asked) return Math.abs(money(existing.amount)) <= moneyHalfUnit();
  const method = String(request.method || existing.method || "").toUpperCase();
  if (method !== String(existing.method || "").toUpperCase()) return false;
  if (Math.abs(money(request.amount ?? existing.amount) - money(existing.amount)) > 0.001) return false;
  if (method !== "MANUAL" && Math.abs(money(request.increment ?? existing.increment ?? 0) - money(existing.increment || 0)) > 0.001) return false;
  return true;
}

function autoDecision(policy: RoundOffPolicy, side: RoundSidePolicy, before: number): RoundDecision {
  if (side.method === "MANUAL") throw new Error("Automatic round-off cannot use Manual");
  const computed = roundToIncrement(before, side.method, side.increment);
  if (Math.abs(computed.amount) - policy.maxAuto > 0.001) throw new Error("Automatic round-off is above the allowed limit");
  return pack(before, true, side.method, side.increment, computed.amount, "AUTO_DEFAULT", policy.accountCode);
}

/**
 * Server authority for one document. A missing request does not round a new
 * document unless Auto is on. A saved choice is kept when the figures match,
 * even after the master switch is turned off.
 */
export function resolveDocumentRoundOff(opts: {
  policy: RoundOffPolicy;
  side: RoundSideName;
  before: number;
  request?: RoundRequest | null;
  existing?: StoredRound | null;
}): RoundDecision {
  const before = money(opts.before);
  const policy = opts.policy;
  const side = policy[opts.side];
  const available = policy.master && side.enabled;
  const existing = opts.existing || null;
  if (opts.request == null) {
    if (existing && Math.abs(money(existing.before ?? money(existing.final - existing.amount)) - before) <= 0.001) {
      return fromStored(before, existing, policy.accountCode);
    }
    if (existing && (existing.enabled || Math.abs(money(existing.amount)) > moneyHalfUnit())) {
      throw new Error("This document already has round-off. Turn Round Off on in Invoice Design before changing it.");
    }
    if (available && side.auto) return autoDecision(policy, side, before);
    return pack(before, false, "OFF", null, 0, "NONE", policy.accountCode);
  }
  const request = opts.request;
  if (existing && sameStored(before, request, existing)) return fromStored(before, existing, policy.accountCode);
  if (existing && !available && (existing.enabled || Math.abs(money(existing.amount)) > moneyHalfUnit())) {
    throw new Error("This document already has round-off. Turn Round Off on in Invoice Design before changing it.");
  }
  const asked = request.enabled === true;
  if (!asked) {
    if (available && side.auto && !side.allowDocument) throw new Error("Round off is required on this document by Invoice Design");
    return pack(before, false, "OFF", null, 0, "NONE", policy.accountCode);
  }
  if (!available) throw new Error("Round off is turned off in Invoice Design");
  if (!side.allowDocument && !side.auto) throw new Error("Round off cannot be applied on this document");
  const method = side.allowMethodChange ? asMethod(request.method, side.method) : side.method;
  if (!side.allowedMethods.includes(method)) throw new Error("That round-off method is not allowed");
  if (!side.allowDocument && side.auto && (method !== side.method || (method !== "MANUAL" && Math.abs(money(request.increment ?? side.increment) - side.increment) > 0.001 && side.allowMethodChange))) {
    /* locked documents still use the approved default below */
  }
  if (!side.allowMethodChange && method !== side.method) throw new Error("This document uses the round-off method from Invoice Design");
  if (method === "MANUAL") {
    if (!side.allowManual) throw new Error("Manual round-off is not allowed");
    const raw = Number(request.amount);
    if (!filsOk(raw)) throw new Error("Round-off must be in fils");
    const amount = money(raw);
    if (Math.abs(amount) - policy.maxManual > 0.001) throw new Error("Round-off is above the allowed limit");
    return pack(before, true, "MANUAL", null, amount, "DOCUMENT_CHOICE", policy.accountCode);
  }
  const increment = money(side.allowMethodChange ? (request.increment ?? side.increment) : side.increment);
  if (!side.allowMethodChange && Math.abs(increment - money(side.increment)) > 0.001) {
    throw new Error("This document uses the round-off increment from Invoice Design");
  }
  if (!side.allowedIncrements.some((n) => Math.abs(n - increment) < 0.001)) throw new Error("That round-off increment is not allowed");
  const computed = roundToIncrement(before, method, increment);
  if (Math.abs(computed.amount) - policy.maxAuto > 0.001) throw new Error("Automatic round-off is above the allowed limit");
  const appliedBy: AppliedBy = side.auto && method === side.method && Math.abs(increment - money(side.increment)) < 0.001 ? "AUTO_DEFAULT" : "DOCUMENT_CHOICE";
  return pack(before, true, method, increment, computed.amount, appliedBy, policy.accountCode);
}

export function invoiceRoundPosting(before: number, vat: number, roundOff: number) {
  const b = money(before);
  const v = money(vat);
  const r = money(roundOff);
  const taxable = money(b - v);
  const party = money(b + r);
  const roDebit = r < -moneyHalfUnit() ? money(-r) : 0;
  const roCredit = r > moneyHalfUnit() ? r : 0;
  const debit = money(party + roDebit);
  const credit = money(taxable + v + roCredit);
  return { taxable, party, roDebit, roCredit, debit, credit, balanced: Math.abs(debit - credit) < 0.001 };
}

export function purchaseRoundPosting(taxable: number, vat: number, roundOff: number, kind: "STANDARD" | "REVERSE" | "ZERO" | "EXEMPT") {
  const t = money(taxable);
  const v = money(vat);
  const r = money(roundOff);
  const chargeVat = kind === "STANDARD" || kind === "REVERSE";
  const base = kind === "STANDARD" ? money(t + v) : t;
  const party = money(base + r);
  const roDebit = r > moneyHalfUnit() ? r : 0;
  const roCredit = r < -moneyHalfUnit() ? money(-r) : 0;
  const debit = money(t + (chargeVat ? v : 0) + roDebit);
  const credit = money(party + (kind === "REVERSE" ? v : 0) + roCredit);
  return { base, party, roDebit, roCredit, debit, credit, balanced: Math.abs(debit - credit) < 0.001 };
}

export function formatRoundOff(amount: number, style: "minus" | "parentheses" = "minus") {
  const n = money(amount);
  const abs = Math.abs(n).toFixed(moneyDecimals());
  if (n < -(moneyHalfUnit() * 0.8) && style === "parentheses") return `(${abs})`;
  if (n < -(moneyHalfUnit() * 0.8)) return `−${abs}`;
  if (n > (moneyHalfUnit() * 0.8)) return abs;
  return (0).toFixed(moneyDecimals());
}
