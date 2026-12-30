// Caps by database engine (Owner 2026-11-03). One place for the numbers; the program reads them here.
//   Standard (PGlite):  6 users per company, 5 companies.
//   PostgreSQL:        50 users per company, 20 companies.
// "Users" = active staff accounts of one company (SuperAdmin is not counted). The licence company limit can only be stricter.
// The same numbers are in src/lib/engine-limits.ts (window code) and licensing/src/engine-caps.ts (licence admin); a test keeps them equal.

export const ENGINE_CAPS = {
  pglite: { users: 6, companies: 5 },
  native: { users: 50, companies: 20 },
};

export function capsFor(engine) {
  return engine === "native" ? ENGINE_CAPS.native : ENGINE_CAPS.pglite;
}

export function engineName(engine) {
  return engine === "native" ? "PostgreSQL" : "Standard (PGlite)";
}

/** The lower of the licence company limit (0 or missing = no licence limit) and the engine cap. */
export function effectiveCompanyLimit(engine, licenceMax) {
  const cap = capsFor(engine).companies;
  const max = Number(licenceMax);
  return Number.isFinite(max) && max > 0 ? Math.min(max, cap) : cap;
}

/** { ok, error } for creating one more counted company. */
export function companyRoomDecision(count, licenceMax, engine) {
  const limit = effectiveCompanyLimit(engine, licenceMax);
  if (Number(count) < limit) return { ok: true, error: "" };
  const max = Number(licenceMax);
  if (Number.isFinite(max) && max > 0 && max <= capsFor(engine).companies) return { ok: false, error: `SJMR Accounting Community allows ${max} companies.` };
  return { ok: false, error: `${engineName(engine)} allows ${limit} companies.${engine === "native" ? "" : " PostgreSQL allows more (Companies › Database engine)."}` };
}
