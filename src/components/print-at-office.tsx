import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { createPortal } from "react-dom";
import { Printer } from "lucide-react";
import { Alert, Button } from "@/components/ui";
import { netSessionId } from "@/lib/local-auth";
import { printAtOffice, type AlsoPrint } from "@/lib/pdf-service";

type Offer = {
  enabled: boolean;
  buttonText: string;
  printers: { name: string; displayName: string }[];
  defaultPrinter: string;
  defaultCopies: number;
  maxCopies: number;
  allowedKinds: string[];
  confirm: boolean;
};

let offerLoad: Promise<Offer | null> | null = null;

function officeHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const sid = netSessionId();
  if (sid) headers["x-sjmr-net-session"] = sid;
  try {
    const superSession = sessionStorage.getItem("sjmr.superadmin-session") || "";
    if (superSession) headers["x-sjmr-superadmin-session"] = superSession;
  } catch {
    /* no extra session */
  }
  return headers;
}

export function resetOfficePrintOffer() {
  offerLoad = null;
}

if (typeof window !== "undefined") {
  window.addEventListener("sjmr-print-offer-reset", () => { offerLoad = null; });
}

function loadOffer() {
  if (!offerLoad) {
    offerLoad = fetch("/__desktop/remote-print", { cache: "no-store", headers: officeHeaders() })
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => (body?.client?.enabled ? body.client as Offer : null))
      .catch(() => null);
  }
  return offerLoad;
}

export function PrintAtOfficeButton({
  kind,
  id,
  docNo,
  html,
  className,
  disabled = false,
  beforePrint,
  menuMode = false,
  startCompact = false,
  controlRef,
  onAvailable,
  copiesFromPreview,
}: {
  kind: string;
  id: string;
  docNo: string;
  html?: string;
  className?: string;
  disabled?: boolean;
  /** Fix 319: runs first (for example makes the delivery note); its documents print after this one. Throwing = nothing printed. */
  beforePrint?: () => Promise<AlsoPrint[]>;
  /** Fix 322: no button of its own (phone cards): the row's three-dot menu starts it through controlRef. */
  menuMode?: boolean;
  /** Fix 859: a list row starts with the printer icon only; the words come back when the user makes the column wide enough. */
  startCompact?: boolean;
  controlRef?: MutableRefObject<{ start: () => void } | null>;
  /** Fix 322: tells the row menu whether Print at office is offered for this document. */
  onAvailable?: (ok: boolean) => void;
  /** Fix 769: the print preview has its own Copies box (receipts). Those copies are already pages of the job, so the printer is told 1 copy and this panel has no Copies box. */
  copiesFromPreview?: number;
}) {
  const [offer, setOffer] = useState<Offer | null>(null);
  const [open, setOpen] = useState(false);
  const [printer, setPrinter] = useState("");
  const [copies, setCopies] = useState(1);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [compact, setCompact] = useState(startCompact);
  const [box, setBox] = useState({ top: 0, left: 0, width: 280, sheet: false });
  const anchorRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    void loadOffer().then((next) => { if (live) setOffer(next); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!note || busy || note === "Printing at office…") return;
    const timer = window.setTimeout(() => setNote(""), 4000);
    return () => window.clearTimeout(timer);
  }, [note, busy]);
  useEffect(() => {
    const cell = anchorRef.current?.closest("td");
    if (!cell || typeof ResizeObserver === "undefined") return;
    const apply = () => setCompact(cell.getBoundingClientRect().width < 110 * (4 / 3));
    apply();
    const watch = new ResizeObserver(apply);
    watch.observe(cell);
    return () => watch.disconnect();
  }, [offer]);
  function place() {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const sheet = window.innerWidth < 640;
    if (sheet) {
      setBox({ top: 0, left: 0, width: window.innerWidth, sheet: true });
      return;
    }
    const width = 280;
    const height = 220;
    const left = Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width));
    const below = rect.bottom + 6;
    const top = below + height > window.innerHeight - 8 ? Math.max(8, rect.top - height - 6) : below;
    setBox({ top, left, width, sheet: false });
  }
  useEffect(() => {
    if (!open) return;
    place();
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (anchorRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    const scroller = anchorRef.current?.closest(".sjmr-list");
    scroller?.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      scroller?.removeEventListener("scroll", place, true);
    };
  }, [open]);
  const available = Boolean(offer && offer.allowedKinds.includes(kind));
  useEffect(() => { onAvailable?.(available); }, [available, onAvailable]);
  if (!offer || !available) {
    if (controlRef) controlRef.current = null;
    return null;
  }
  const remembered = typeof localStorage !== "undefined" ? localStorage.getItem("sjmr.office-printer") || "" : "";
  const chosen = offer.printers.some((row) => row.name === printer)
    ? printer
    : offer.printers.some((row) => row.name === remembered)
      ? remembered
      : offer.defaultPrinter || offer.printers[0]?.name || "";
  const display = offer.printers.find((row) => row.name === chosen)?.displayName || chosen;
  const go = async (name: string, count: number) => {
    setNote("Printing at office…");
    setBusy(true);
    let also: AlsoPrint[] = [];
    try {
      if (beforePrint) also = await beforePrint();
    } catch (error) {
      setBusy(false);
      setNote(`Nothing was printed. ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const res = await printAtOffice({ kind, id, docNo, printer: name, copies: count, html: also.length ? undefined : html, also });
    setBusy(false);
    if (!res.ok) { setNote(res.error || "Could not print"); return; }
    try { localStorage.setItem("sjmr.office-printer", name); } catch { /* ignore */ }
    setOpen(false);
    setNote(`Sent to ${res.printer || display}`);
  };
  const start = () => {
    if (disabled || busy) return;
    if (open) {
      setOpen(false);
      return;
    }
    if (offer.printers.length <= 1 && !offer.confirm) {
      void go(chosen, copiesFromPreview ? 1 : offer.defaultCopies || 1);
      return;
    }
    setPrinter(chosen);
    setCopies(offer.defaultCopies || 1);
    setOpen(true);
  };
  if (controlRef) controlRef.current = { start };
  const panel = open ? (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Print at office"
      className={box.sheet
        ? "fixed inset-x-0 bottom-0 z-50 grid max-h-[80vh] gap-2 overflow-y-auto rounded-t-xl border border-border bg-surface p-3 text-sm shadow-lg"
        : "fixed z-50 grid gap-2 rounded-md border border-border bg-surface p-2 text-xs shadow-lg"}
      style={box.sheet ? undefined : { top: box.top, left: box.left, width: box.width }}
    >
      <label className="grid gap-1">
        Printer
        <select className="h-9 rounded-md border border-border bg-surface px-2" value={chosen} onChange={(e) => setPrinter(e.target.value)}>
          {offer.printers.map((row) => <option key={row.name} value={row.name}>{row.displayName || row.name}</option>)}
        </select>
      </label>
      {copiesFromPreview ? null : <label className="grid gap-1">
        Copies
        <input className="h-9 rounded-md border border-border px-2" type="number" min={1} max={offer.maxCopies} value={copies} onChange={(e) => setCopies(Number(e.target.value))} />
      </label>}
      {offer.confirm ? <p>Print {copiesFromPreview || copies} {(copiesFromPreview || copies) === 1 ? "copy" : "copies"} on {display}?</p> : null}
      <span className="flex gap-2">
        <Button type="button" disabled={busy} onClick={() => void go(chosen, copiesFromPreview ? 1 : copies)}>Print</Button>
        <Button type="button" variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
      </span>
    </div>
  ) : null;
  const toast = note ? (
    <div className="fixed bottom-4 right-4 z-50 max-w-sm">
      <Alert tone={note === "Printing at office…" ? "warn" : note.startsWith("Sent to ") ? "success" : "danger"}>{note}</Alert>
    </div>
  ) : null;
  return (
    <span ref={anchorRef} className="inline-flex">
      {menuMode ? null : <Button
        type="button"
        variant="secondary"
        className={`h-9 min-h-9 whitespace-nowrap px-2.5 text-xs ${className || ""}`}
        disabled={disabled || busy}
        aria-label="Print at office"
        title="Print at office"
        onClick={start}
      >
        <Printer className="h-3.5 w-3.5" />
        {compact ? null : (offer.buttonText || "Print at office")}
      </Button>}
      {typeof document !== "undefined" && panel ? createPortal(panel, document.body) : null}
      {typeof document !== "undefined" && toast ? createPortal(toast, document.body) : null}
    </span>
  );
}
