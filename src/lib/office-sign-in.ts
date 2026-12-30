import { isSuperAdminUser } from "@/lib/super-admin";
import { DuplicateSignInError, MAIN_PC_UNREACHABLE } from "@/lib/local-auth";
import type { Staff } from "@/lib/types";

export { MAIN_PC_UNREACHABLE };

const KEPT = new Set([
  "Wrong password",
  "Unknown user",
  "This account is disabled",
  "Username is required",
  "Password is required",
  "Sign in to this company first. The books were not changed.",
]);

export const MAIN_PC_BOOKS_DOWN = "This PC could not finish sign-in. The books on this computer did not answer. Wait a moment and try again. This is not a VPN problem.";

export function mapOfficeReachError(err: unknown, where: "server" | "office" = "office"): string {
  const msg = err instanceof Error ? err.message : String(err || "");
  if (!msg) return "Sign-in failed";
  if (KEPT.has(msg)) return msg;
  const reach = msg === MAIN_PC_UNREACHABLE || /could not reach|failed to fetch|fetch failed|networkerror|econnrefused|enotfound|not reachable|aborted/i.test(msg);
  if (!reach) return msg;
  return where === "server" ? MAIN_PC_BOOKS_DOWN : MAIN_PC_UNREACHABLE;
}

/**
 * Desktop and LAN sign in first, then open the books.
 * A single-PC IndexedDB install still opens the local books before the password check.
 */
export async function signInThenWarm(username: string, password: string, opts?: { force?: boolean }): Promise<{ staff: Staff; desktop: boolean }> {
  const superAdmin = isSuperAdminUser(username);
  const { readDesktopMeta } = await import("@/lib/lan-sql");
  let desktop = false;
  if (!superAdmin) {
    desktop = Boolean(await readDesktopMeta());
    if (!desktop) {
      const db = await import("@/lib/local-db");
      await db.warmupBooks();
    }
  }
  const { signInLocal } = await import("@/lib/local-auth");
  const { officeBridge } = await import("@/lib/office-bridge");
  const where = typeof officeBridge()?.hostPdfToken === "function" ? "server" : "office";
  let staff: Staff;
  try {
    staff = await signInLocal(username, password, opts);
  } catch (err) {
    if (err instanceof DuplicateSignInError) throw err;
    if (desktop) throw new Error(mapOfficeReachError(err, where), { cause: err });
    throw err;
  }
  if (desktop && !staff.must_change_password) {
    const db = await import("@/lib/local-db");
    try {
      await db.warmupBooks();
    } catch (err) {
      throw new Error(mapOfficeReachError(err, where), { cause: err });
    }
  }
  return { staff, desktop };
}
