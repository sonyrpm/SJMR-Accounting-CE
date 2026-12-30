/** Keeps wheel movement in the open popup, including legacy forms and portalled lists. */
export const MODAL_ROOT_SELECTOR = '.sjmr-form-dialog-overlay, [role="dialog"][aria-modal="true"], .fixed.inset-0.place-items-center, .fixed.inset-0.items-center';

export function canScrollWheel(el: HTMLElement, delta: number, axis: "x" | "y" = "y") {
  const position = axis === "x" ? el.scrollLeft : el.scrollTop;
  const visible = axis === "x" ? el.clientWidth : el.clientHeight;
  const total = axis === "x" ? el.scrollWidth : el.scrollHeight;
  return delta < 0 ? position > 0 : delta > 0 && position + visible < total - 1;
}

export function installModalScrollGuard(doc: Document, win: Window & typeof globalThis) {
  let roots: HTMLElement[] = [];
  const refresh = () => {
    roots = Array.from(doc.querySelectorAll<HTMLElement>(MODAL_ROOT_SELECTOR)).filter(el => el.getClientRects().length > 0);
    doc.documentElement.classList.toggle("sjmr-modal-open", roots.length > 0);
  };
  const wheel = (event: WheelEvent) => {
    if (event.ctrlKey || !roots.length) return; // Preserve the user's browser zoom shortcut.
    const target = event.target instanceof win.Element ? event.target as HTMLElement : null;
    if (!target) return;
    const root = roots.find(el => el.contains(target)) || target.closest<HTMLElement>(".search-select-menu");
    if (root) {
      for (let el: HTMLElement | null = target; el; el = el.parentElement) {
        const style = win.getComputedStyle(el);
        if (/auto|scroll/.test(style.overflowY) && canScrollWheel(el, event.deltaY)) return;
        if (/auto|scroll/.test(style.overflowX) && canScrollWheel(el, event.deltaX, "x")) return;
        if (el === root) break;
      }
    }
    event.preventDefault();
  };
  const Observer = win.MutationObserver;
  const observer = new Observer(refresh);
  observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "role", "aria-modal"] });
  doc.addEventListener("wheel", wheel, { capture: true, passive: false });
  refresh();
  return () => {
    observer.disconnect();
    doc.removeEventListener("wheel", wheel, true);
    doc.documentElement.classList.remove("sjmr-modal-open");
  };
}
