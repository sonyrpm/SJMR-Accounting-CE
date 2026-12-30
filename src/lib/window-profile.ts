import { applyWindowProfile } from "@/lib/tax/active";

/**
 * Fix 179: before the first screen of a signed-in window is drawn, the open company's tax rules, currency and decimals are set from its
 * settings (one getMe call). Waits at most 4 seconds, so a slow main PC never keeps the window from opening.
 */
export async function primeWindowProfile(): Promise<void> {
  const work = (async () => {
    try {
      const { getMe } = await import("@/lib/server/masters");
      const me = await getMe();
      applyWindowProfile(me?.settings as Record<string, unknown> | undefined);
    } catch {
      /* the screens set it again when their own settings arrive */
    }
  })();
  await Promise.race([work, new Promise<void>((resolve) => setTimeout(resolve, 4000))]);
}
