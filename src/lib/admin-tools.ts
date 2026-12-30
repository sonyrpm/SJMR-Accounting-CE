/**
 * Community Edition: no Developer (SuperAdmin) signs in. The administrator runs the tools that used to be on the
 * Developer screen, from Settings › Administration › Admin tools.
 */
export function adminToolsRole(role: unknown): boolean {
  const name = String(role || "").toUpperCase();
  return name === "ADMIN" || name === "SUPERADMIN";
}
