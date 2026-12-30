// Caps by database engine (Owner 2026-11-03): the window-side copy of desktop/engine-limits.mjs (a test keeps both equal).
// "Users" = active staff accounts of one company (SuperAdmin is not counted).

export type EngineKind = "pglite" | "native";

export const ENGINE_CAPS: Record<EngineKind, { users: number; companies: number }> = {
  pglite: { users: 6, companies: 5 },
  native: { users: 50, companies: 20 },
};

/** The engine of the open books. The main PC's books server sets `globalThis.__sjmrEngine`; anything else is Standard. */
export function activeEngine(): EngineKind {
  try {
    const hook = (globalThis as { __sjmrEngine?: () => string }).__sjmrEngine;
    return hook && hook() === "native" ? "native" : "pglite";
  } catch {
    return "pglite";
  }
}

export function userLimitMessage(engine: EngineKind): string {
  const cap = ENGINE_CAPS[engine].users;
  return engine === "native"
    ? `PostgreSQL allows ${cap} users per company.`
    : `Standard (PGlite) allows ${cap} users per company. PostgreSQL allows more (Companies › Database engine).`;
}

/** Throws the plain message when one more active user would pass the cap. `activeOthers` = active users other than the one being saved. */
export function assertUserRoom(activeOthers: number, engine: EngineKind = activeEngine()): void {
  if (activeOthers >= ENGINE_CAPS[engine].users) throw new Error(userLimitMessage(engine));
}

export async function countActiveStaff(
  sql: { query: <T = unknown>(text: string, params?: unknown[]) => Promise<T[]> },
  excludeId = "",
): Promise<number> {
  const rows = await sql.query<{ n: number | string }>(
    "select count(*) as n from staff_users where is_active = true and upper(coalesce(role,'')) <> 'SUPERADMIN' and id <> $1",
    [excludeId],
  );
  return Number(rows[0]?.n || 0);
}

/** The user cap is for ordinary administrators. The Developer (SuperAdmin) is never limited by it (AGENTS.project.md section 3); no staff SUPERADMIN role and no general bypass is created. */
export function userCapApplies(actorRole: string | null | undefined): boolean {
  return String(actorRole || "").toUpperCase() !== "SUPERADMIN";
}

/** After an insert or a reactivation: two requests that arrived together could both have passed the check, so the count is taken again; over the cap the caller takes its own change back. */
export async function userCapExceeded(
  sql: { query: <T = unknown>(text: string, params?: unknown[]) => Promise<T[]> },
  engine: EngineKind = activeEngine(),
): Promise<boolean> {
  return (await countActiveStaff(sql)) > ENGINE_CAPS[engine].users;
}
