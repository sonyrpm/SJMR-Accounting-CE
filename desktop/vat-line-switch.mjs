// Fix 409 / Fix 411: the licence admin's per-company switches on the customer's main PC.
// - "vatLine.<company id>": UAE item line VAT rounding (Fix 408), settings.vat_line_rounding, UAE companies only.
// - "inclRate.<company id>": incl. VAT rate to 2 decimals (Fix 411), settings.incl_vat_rate_2dp, every company.
// Each setting lives in the company's books (null = not set = Off for vatLine, On for inclRate), the same column the Developer screen sets. The open
// company is written at once; a closed company keeps the change in a small file in its own folder and takes it into its
// books when it is next opened (closed books are never opened or written from here). The same file remembers the last
// value seen, so the admin sees every company.
import fs from "node:fs";
import path from "node:path";

export const VAT_LINE_KEY = /^vatLine\.([A-Za-z0-9_-]{1,64})$/;
export const VAT_LINE_FILE = "vat-line-rounding.json";
export const INCL_RATE_KEY = /^inclRate\.([A-Za-z0-9_-]{1,64})$/;
export const INCL_RATE_FILE = "incl-vat-rate.json";
/** Every per-company switch key the licence admin may send. */
export const COMPANY_SWITCH_KEY = /^(vatLine|inclRate)\.([A-Za-z0-9_-]{1,64})$/;

/** Only UAE companies have the VAT line switch (registry country; an old registry row without one is the default, AE). */
export function uaeCompanies(registry, defaultCountry = "AE") {
  return (registry?.companies || []).filter((row) => row && row.id && String(row.country || defaultCountry).toUpperCase() === "AE");
}

export function allCompanies(registry) {
  return (registry?.companies || []).filter((row) => row && row.id);
}

export const SWITCHES = {
  vatLine: {
    prefix: "vatLine",
    column: "vat_line_rounding",
    defaultOn: false,
    file: VAT_LINE_FILE,
    audit: "SET_VAT_LINE_ROUNDING",
    entity: "vat-line-rounding",
    idPrefix: "vatline",
    companies: (registry) => uaeCompanies(registry),
    note: (on) => `UAE item line VAT rounding set to ${on ? "On (per line)" : "Off (per rate on summed lines)"} from the licence admin; saved documents keep their stored VAT`,
  },
  inclRate: {
    prefix: "inclRate",
    column: "incl_vat_rate_2dp",
    defaultOn: true,
    file: INCL_RATE_FILE,
    audit: "SET_INCL_VAT_RATE_2DP",
    entity: "incl-vat-rate",
    idPrefix: "inclrate",
    companies: (registry) => allCompanies(registry),
    note: (on) => `Incl. VAT rate to 2 decimals set to ${on ? "On (rate rounded to 2 decimals, amount = rate x qty)" : "Off (4-decimal rate)"} from the licence admin; saved documents keep their stored values`,
  },
};

const spec = (kind) => SWITCHES[kind] || SWITCHES.vatLine;

export function switchFile(companyDir, kind = "vatLine") {
  return path.join(companyDir, spec(kind).file);
}

/** { known: true | false | null, pending: true | false | null } */
export function readSwitchFile(companyDir, kind = "vatLine") {
  try {
    const raw = JSON.parse(fs.readFileSync(switchFile(companyDir, kind), "utf8"));
    const pick = (v) => (v === true || v === false ? v : null);
    return { known: pick(raw.known), pending: pick(raw.pending) };
  } catch {
    return { known: null, pending: null };
  }
}

export function writeSwitchFile(companyDir, patch, kind = "vatLine") {
  const next = { ...readSwitchFile(companyDir, kind), ...patch, at: new Date().toISOString() };
  fs.mkdirSync(companyDir, { recursive: true });
  fs.writeFileSync(switchFile(companyDir, kind), JSON.stringify(next) + "\n", { mode: 0o600 });
  return next;
}

/** What the admin table shows: "on Acme", "off (pending) Acme". Not set = off for vatLine, on for inclRate. */
export function vatLineStateValue(on, pending, name) {
  return `${on ? "on" : "off"}${pending ? " (pending)" : ""} ${String(name || "").trim()}`.trim().slice(0, 90);
}

/** The setting in the open books: true / false / null (not set, or books from before the column). */
export async function readOpenSwitch(query, kind = "vatLine") {
  try {
    const rows = await query(`select to_jsonb(s) -> '${spec(kind).column}' as v from settings s where id = 'company'`, []);
    const v = rows[0]?.v;
    return v === true || v === "true" ? true : v === false || v === "false" ? false : null;
  } catch {
    return null;
  }
}

/** Writes the switch into the open books and the audit trail; returns "already" or "done". */
export async function writeOpenSwitch(query, on, actor = "Licence admin", kind = "vatLine") {
  const s = spec(kind);
  const def = Boolean(s.defaultOn);
  const before = await readOpenSwitch(query, kind);
  if ((before ?? def) === on && before !== null) return "already";
  await query(`alter table settings add column if not exists ${s.column} boolean`, []);
  await query(`update settings set ${s.column} = $1 where id = 'company'`, [on]);
  if ((before ?? def) === on) return "already";
  try {
    await query(
      `insert into audit_logs (id, user_id, user_name, action, entity_type, entity_id, notes) values ($1, null, $2, '${s.audit}', 'Developer', '${s.entity}', $3)`,
      [`${s.idPrefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, actor, s.note(on)],
    );
  } catch {
    /* an old audit table: the licence admin keeps its own event row */
  }
  return "done";
}

/** On company open: a change queued while the company was closed goes into its books. */
export async function applyPendingSwitch(companyDir, query, kind = "vatLine") {
  const file = readSwitchFile(companyDir, kind);
  if (file.pending === null) {
    const now = await readOpenSwitch(query, kind);
    if (now !== file.known && fs.existsSync(switchFile(companyDir, kind))) writeSwitchFile(companyDir, { known: now }, kind);
    return null;
  }
  const result = await writeOpenSwitch(query, file.pending, "Licence admin", kind);
  writeSwitchFile(companyDir, { known: file.pending, pending: null }, kind);
  return result;
}

/** Every switch at once, for the books server's company open. */
export async function applyPendingSwitches(companyDir, query) {
  const out = {};
  for (const kind of Object.keys(SWITCHES)) {
    try {
      out[kind] = await applyPendingSwitch(companyDir, query, kind);
    } catch {
      out[kind] = "failed";
    }
  }
  return out;
}

/**
 * The rows the PC reports to the licence admin, and applying its ticks.
 * deps: { registry, companyDir(row), openDir, query }
 */
export async function switchState(deps, kind = "vatLine") {
  const s = spec(kind);
  const state = {};
  for (const row of s.companies(deps.registry)) {
    const dir = deps.companyDir(row);
    const file = readSwitchFile(dir, kind);
    const open = Boolean(deps.openDir) && path.resolve(deps.openDir) === path.resolve(dir);
    const stored = open ? await readOpenSwitch(deps.query, kind) : file.known;
    const on = file.pending ?? stored ?? Boolean(s.defaultOn);
    state[`${s.prefix}.${row.id}`] = vatLineStateValue(on, !open && file.pending !== null, row.name);
  }
  return state;
}

export async function companySwitchState(deps) {
  const state = {};
  for (const kind of Object.keys(SWITCHES)) Object.assign(state, await switchState(deps, kind));
  return state;
}

export async function applyCompanySwitchItems(items, deps) {
  const results = {};
  const rowsByKind = {};
  for (const [key, value] of Object.entries(items || {})) {
    const m = COMPANY_SWITCH_KEY.exec(key);
    if (!m || (value !== "on" && value !== "off")) continue;
    const kind = m[1];
    rowsByKind[kind] ||= new Map(spec(kind).companies(deps.registry).map((row) => [String(row.id), row]));
    const row = rowsByKind[kind].get(m[2]);
    if (!row) {
      results[key] = "failed";
      continue;
    }
    const on = value === "on";
    const dir = deps.companyDir(row);
    const open = Boolean(deps.openDir) && path.resolve(deps.openDir) === path.resolve(dir);
    try {
      if (open) {
        results[key] = await writeOpenSwitch(deps.query, on, "Licence admin", kind);
        writeSwitchFile(dir, { known: on, pending: null }, kind);
      } else {
        const file = readSwitchFile(dir, kind);
        if ((file.known ?? Boolean(spec(kind).defaultOn)) === on && file.pending === null) results[key] = "already";
        else {
          writeSwitchFile(dir, { pending: on }, kind);
          results[key] = "done (when the company is opened)";
        }
      }
    } catch {
      results[key] = "failed";
    }
  }
  return results;
}

// Fix 409 names, kept for the VAT line switch.
export const vatLineFile = (companyDir) => switchFile(companyDir, "vatLine");
export const readVatLineFile = (companyDir) => readSwitchFile(companyDir, "vatLine");
export const writeVatLineFile = (companyDir, patch) => writeSwitchFile(companyDir, patch, "vatLine");
export const readOpenVatLine = (query) => readOpenSwitch(query, "vatLine");
export const writeOpenVatLine = (query, on, actor = "Licence admin") => writeOpenSwitch(query, on, actor, "vatLine");
export const applyPendingVatLine = (companyDir, query) => applyPendingSwitch(companyDir, query, "vatLine");
export const vatLineState = (deps) => switchState(deps, "vatLine");
/** Fix 409 name: applies only the vatLine items it is given (other keys are left for their own switch). */
export async function applyVatLineItems(items, deps) {
  const only = Object.fromEntries(Object.entries(items || {}).filter(([key]) => VAT_LINE_KEY.test(key)));
  return applyCompanySwitchItems(only, deps);
}
