import { useQuery } from "@tanstack/react-query";
import { getMe } from "@/lib/server/masters";
import { ME_IMAGE_FIELDS } from "@/lib/me-images";
import { hasPerm, type ActionKey, type ModuleKey } from "@/lib/permissions";
import { applyWindowProfile } from "@/lib/tax/active";
import { setReportUser } from "@/lib/report-design";

/**
 * Fix 283: the "me" query (signed-in user, permissions, settings). Every screen that calls useApp() watches it, and the old code gave EVERY
 * watcher its own 15 s timer: 85 call sites meant several full requests every 15 s, each carrying the whole settings row. Now the watchers
 * only read it (and refresh when a screen opens or the window gets focus, as before); ONE timer lives in the app frame (useAppPoll).
 */
export const ME_POLL_MS = 30_000;
/** The pictures of the settings this window already has (see getMe `imagesTag`). */
const heldImages: { tag: string; values: Record<string, unknown> } = { tag: "", values: {} };
/** For tests, and when the company changes. */
export function forgetHeldImages() {
  heldImages.tag = "";
  heldImages.values = {};
}
export const meQueryOptions = {
  queryKey: ["me"] as const,
  queryFn: async () => {
    // Fix 292: send the tag of the pictures this window holds; the main PC leaves them out while they are unchanged
    const me = await getMe(heldImages.tag ? { data: { imagesTag: heldImages.tag } } : undefined);
    if (me?.imagesOmitted && me.settings) {
      Object.assign(me.settings as Record<string, unknown>, heldImages.values);
    } else if (me?.settings) {
      heldImages.tag = me.imagesTag || "";
      heldImages.values = {};
      for (const key of ME_IMAGE_FIELDS) heldImages.values[key] = (me.settings as Record<string, unknown>)[key];
    }
    // set the tax rules, currency and decimals of the open company before any screen formats an amount
    applyWindowProfile(me?.settings as Record<string, unknown> | undefined);
    // Fix 742: "Printed by <user>" on reports
    setReportUser(me?.staff?.name);
    return me;
  },
  // A section mounting just after a refresh or window restore can reuse that result.
  staleTime: 5_000,
  refetchOnWindowFocus: true,
};

/** Call once, in the app frame: keeps the permissions and settings fresh (not while the window is hidden, TanStack pauses it). */
export function useAppPoll() {
  useQuery({ ...meQueryOptions, refetchInterval: ME_POLL_MS });
}

export function useApp() {
  const q = useQuery(meQueryOptions);
  const staff = q.data?.staff;
  const settings = q.data?.settings;
  const can = (module: ModuleKey, action: ActionKey) =>
    Boolean(staff && hasPerm(staff.permissions, module, action, staff.role));
  return { staff, settings, can, loading: q.isPending, refresh: q.refetch };
}
