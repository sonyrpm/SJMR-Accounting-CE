/**
 * Marker used by every server action (`.middleware([authMiddleware])`).
 *
 * SJMR checks the signed-in user on the main PC (`desktop/server-fns-host.mjs` and the permission checks in `src/lib/staff.ts`),
 * so this marker does nothing by itself.
 */
export const authMiddleware = {};
