/**
 * Fix 853: in the Android app a tapped link opens inside the page that is already loaded.
 * A plain link loads the whole program again from the main PC, which takes seconds over a VPN. The office PC is not changed.
 */
type RouterLike = { navigate: (to: { href: string }) => unknown; getMatchedRoutes: (path: string) => readonly [unknown, unknown, { id: string } | undefined] };

export const inAndroidApp = () => typeof navigator !== "undefined" && /SJMRAndroid\//.test(navigator.userAgent);

/** Only another screen of the signed-in program. The same screen (a blank form again, another document in the same form) needs a fresh load, because its form keeps what was typed. */
export function opensInside(router: RouterLike, from: string, to: URL, origin: string): boolean {
  if (to.origin !== origin) return false;
  const a = router.getMatchedRoutes(from)[2]?.id, b = router.getMatchedRoutes(to.pathname)[2]?.id;
  return Boolean(a && b && a !== b && a.startsWith("/_authed/") && b.startsWith("/_authed/"));
}

let router: RouterLike | null = null;

/** True when the address was opened inside the loaded page; false = load it as before. */
export function openInside(href: string): boolean {
  if (!router || !inAndroidApp()) return false;
  const to = new URL(href, window.location.href);
  if (!opensInside(router, window.location.pathname, to, window.location.origin)) return false;
  void router.navigate({ href: to.pathname + to.search + to.hash });
  return true;
}

/** Runs after every other click handler, so a button or link with its own action keeps it. */
export function keepLinksInside(next: RouterLike): () => void {
  if (!inAndroidApp()) return () => undefined;
  router = next;
  const click = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
    if (openInside(link.href)) event.preventDefault();
  };
  window.addEventListener("click", click);
  return () => { window.removeEventListener("click", click); if (router === next) router = null; };
}
