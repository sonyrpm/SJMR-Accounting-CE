export const PRINT_PREVIEW_EVENT = "sjmr-print-preview";

export type PrintPreviewDetail = {
  kind: string;
  id: string;
  pdf?: boolean;
};

export function openPrintPreview(kind: string, id: string, opts?: { pdf?: boolean }) {
  if (typeof window === "undefined" || !kind || !id) return;
  window.dispatchEvent(new CustomEvent<PrintPreviewDetail>(PRINT_PREVIEW_EVENT, { detail: { kind, id, pdf: Boolean(opts?.pdf) } }));
}

function parsePrintUrl(raw: string): { kind: string; id: string; pdf: boolean } | null {
  try {
    const u = new URL(raw, window.location.origin);
    const m = u.pathname.match(/\/print\/([^/]+)\/([^/]+)/);
    if (!m) return null;
    return { kind: decodeURIComponent(m[1]!), id: decodeURIComponent(m[2]!), pdf: u.searchParams.get("pdf") === "1" };
  } catch {
    return null;
  }
}

/** Keep Print inside this window — never a new Chrome/Edge tab. */
export function installPrintGuards() {
  if (typeof window === "undefined") return;
  const w = window as Window & { __sjmrPrintGuards__?: boolean };
  if (w.__sjmrPrintGuards__) return;
  w.__sjmrPrintGuards__ = true;

  document.addEventListener(
    "click",
    (e) => {
      const a = (e.target as HTMLElement | null)?.closest?.("a[href*='/print/']") as HTMLAnchorElement | null;
      if (!a) return;
      const parsed = parsePrintUrl(a.getAttribute("href") || a.href || "");
      if (!parsed) return;
      e.preventDefault();
      e.stopPropagation();
      openPrintPreview(parsed.kind, parsed.id, { pdf: parsed.pdf });
    },
    true,
  );

  const orig = window.open.bind(window);
  window.open = ((url?: string | URL, target?: string, features?: string) => {
    const parsed = parsePrintUrl(String(url || ""));
    if (parsed) {
      openPrintPreview(parsed.kind, parsed.id, { pdf: parsed.pdf });
      return null;
    }
    return orig(url as string, target, features);
  }) as typeof window.open;
}
