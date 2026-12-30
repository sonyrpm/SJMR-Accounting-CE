/** SuperAdmin is never asked for the Hi-Sec PIN. */
export function skipHiSecPin(role: string | null | undefined) {
  return String(role || "").toUpperCase() === "SUPERADMIN";
}
