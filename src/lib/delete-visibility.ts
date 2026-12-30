import type { ActionKey, ModuleKey } from "@/lib/permissions";

/** Hide delete is a visibility preference. It does not replace the service PIN check. SuperAdmin is never hidden. */
export function deleteButtonsHidden(
  settings: { hide_delete_buttons?: boolean } | null | undefined,
  role?: string | null,
) {
  const who = String(role || "").toUpperCase();
  if (who === "SUPERADMIN") return false;
  try {
    // A SuperAdmin session left in the window never unhides delete for a signed-in staff role.
    if (!who && typeof sessionStorage !== "undefined" && sessionStorage.getItem("sjmr.superadmin-session")) return false;
  } catch {
    /* no browser session */
  }
  return Boolean(settings?.hide_delete_buttons);
}

export function rowDeleteAllowed(
  can: (module: ModuleKey, action: ActionKey) => boolean,
  settings: { hide_delete_buttons?: boolean } | null | undefined,
  module: ModuleKey,
  eligible = true,
  role?: string | null,
) {
  return Boolean(eligible) && can(module, "delete") && can("hiSec", "delete") && !deleteButtonsHidden(settings, role);
}
