const SUPER_AUDIT = new Set(["SUPERADMIN_LOGIN", "SUPERADMIN_LOGIN_FAIL", "SUPERADMIN_LOCKOUT"]);

/** Other users must not see SuperAdmin in the audit trail. SuperAdmin still sees every row. */
export function auditRowHiddenFrom(
  row: { user_id?: unknown; user_name?: unknown; action?: unknown; entity_type?: unknown },
  viewerRole?: string | null,
) {
  if (String(viewerRole || "").toUpperCase() === "SUPERADMIN") return false;
  if (String(row.user_id || "") === "superadmin-local") return true;
  if (/^superadmin$/i.test(String(row.user_name || "").replace(/\s+/g, ""))) return true;
  const action = String(row.action || "");
  if (String(row.entity_type || "") === "Developer" && SUPER_AUDIT.has(action)) return true;
  return false;
}
