import { Link, useRouter } from "@tanstack/react-router";
import { ChevronRight, Pin, PinOff, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { cn } from "@/lib/utils";
import { applyNavFont, applyNavRow, applyNavWidth, DEFAULT_NAV_FONT, NAV_CHANGE_EVENT, pinnedFontPx, ptToPx, readNavFont, readNavRow, readNavWidth } from "@/lib/nav-font";
import { effectivePins, groupOfPath, MAX_PINS, pinsKey, readPins, searchNav, togglePin, writePins } from "@/lib/nav-menu";

export type NavMenuItem = { name: string; href: string; section?: string };
export type NavMenuGroup = {
  title: string;
  icon: ComponentType<{ className?: string }>;
  /** A group with one screen and no list (the Dashboard) is drawn as a plain link. */
  single?: boolean;
  /** Drawn in red and kept apart (Developer). */
  danger?: boolean;
  items: NavMenuItem[];
};

/**
 * The side menu (Fix 133): groups that open one at a time, a pinned row, and a search (Ctrl+K on the desktop menu).
 * `groups` already holds only the screens this user may open; `label` gives a screen its name for the open company (Reports & GST).
 */
export function NavMenu({
  groups,
  pathname,
  label,
  userId,
  onNavigate,
  hotkey = false,
  canCreateReceipt = false,
}: {
  groups: NavMenuGroup[];
  pathname: string;
  label: (item: NavMenuItem) => string;
  userId?: string | null;
  onNavigate?: () => void;
  hotkey?: boolean;
  canCreateReceipt?: boolean;
}) {
  const router = useRouter();
  const key = pinsKey(userId);
  const [saved, setSaved] = useState<string[] | null>(() => (typeof window === "undefined" ? null : readPins(window.localStorage, key)));
  const [openTitle, setOpenTitle] = useState<string | undefined>(() => groupOfPath(groups, pathname));
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [full, setFull] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // The group of the screen being shown opens by itself when the address changes.
  useEffect(() => {
    const own = groupOfPath(groups, pathname);
    if (own) setOpenTitle(own);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only an address change re-opens the group (a closed group stays closed while the user reads)
  }, [pathname]);

  // The text sizes chosen in Settings > Display (per PC).
  const [look, setLook] = useState({ width: 256, itemPx: ptToPx(DEFAULT_NAV_FONT.item) });
  useEffect(() => {
    if (typeof window === "undefined") return;
    const read = () => {
      const font = readNavFont(window.localStorage);
      const width = readNavWidth(window.localStorage);
      applyNavFont(font, document.documentElement);
      applyNavWidth(width, document.documentElement);
      applyNavRow(readNavRow(window.localStorage), document.documentElement);
      setLook({ width, itemPx: ptToPx(font.item) });
    };
    read();
    window.addEventListener(NAV_CHANGE_EVENT, read);
    return () => window.removeEventListener(NAV_CHANGE_EVENT, read);
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") setSaved(readPins(window.localStorage, key));
  }, [key]);

  useEffect(() => {
    if (!hotkey) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkey]);

  const all = useMemo(() => groups.flatMap((g) => g.items.map((item) => ({ ...item, group: g.title, name: label(item) }))), [groups, label]);
  const allowed = useMemo(() => new Set(all.map((x) => x.href)), [all]);
  const pins = useMemo(() => effectivePins(saved, allowed), [saved, allowed]);
  const byHref = useMemo(() => new Map(all.map((x) => [x.href, x])), [all]);
  const results = useMemo(() => {
    const tasks = all.flatMap(item => {
      if (item.href === "/receipts" && canCreateReceipt) return [{ ...item, href: "/receipts/new", name: "New receipt" }];
      return [];
    });
    return searchNav([...tasks, ...all], query);
  }, [all, query, canCreateReceipt]);

  const flip = (href: string) => {
    const next = togglePin(pins, href);
    setFull(next.refused);
    if (next.refused) return;
    setSaved(next.pins);
    if (typeof window !== "undefined") writePins(window.localStorage, key, next.pins);
  };

  const go = (href: string) => {
    setQuery("");
    onNavigate?.();
    void router.navigate({ href });
  };

  const active = (href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));

  const row = (item: { name: string; href: string }, shown: string) => {
    const pinned = pins.includes(item.href);
    return (
      <div key={item.href} className="group/item flex items-center">
        <Link
          to={item.href as "/"}
          onClick={onNavigate}
          style={{ fontSize: "var(--nav-item-size, 15px)" }}
          className={cn(
            "min-w-0 flex-1 truncate rounded-md px-2.5 py-[var(--nav-row-pad,8px)] font-medium transition-colors",
            active(item.href) ? "bg-primary font-medium text-primary-fg" : "text-ink-fg/75 hover:bg-white/10 hover:text-ink-fg",
          )}
        >
          {shown}
        </Link>
        <button
          type="button"
          onClick={() => flip(item.href)}
          title={pinned ? "Remove from the pinned row" : "Pin to the top"}
          aria-label={`${pinned ? "Unpin" : "Pin"} ${shown}`}
          className="ml-0.5 shrink-0 rounded p-1.5 text-ink-muted opacity-100 hover:bg-white/10 hover:text-ink-fg focus:opacity-100 md:opacity-0 md:group-hover/item:opacity-100"
        >
          {pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
        </button>
      </div>
    );
  };

  const searching = query.trim().length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-3 pb-2 pt-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-ink-muted" />
          <input
            ref={input}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setCursor(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                input.current?.blur();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setCursor((c) => Math.min(c + 1, Math.max(0, results.length - 1)));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setCursor((c) => Math.max(0, c - 1));
              } else if (e.key === "Enter" && results[cursor]) {
                e.preventDefault();
                go(results[cursor]!.href);
              }
            }}
            placeholder="Go to a screen..."
            aria-label="Go to a screen"
            autoComplete="off"
            className="h-9 w-full rounded-lg border border-white/15 bg-white/5 pl-8 pr-14 text-sm text-ink-fg placeholder:text-ink-muted focus:border-primary focus:outline-none"
          />
          {searching ? (
            <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="absolute right-2 top-2 rounded p-0.5 text-ink-muted hover:text-ink-fg">
              <X className="h-4 w-4" />
            </button>
          ) : hotkey ? (
            <kbd className="pointer-events-none absolute right-2 top-2 rounded border border-white/15 px-1.5 text-[10.5px] text-ink-muted">Ctrl K</kbd>
          ) : null}
        </div>
      </div>

      <nav className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-3 pb-3 [scrollbar-gutter:stable]" aria-label="Main menu">
        {searching ? (
          results.length ? (
            <div className="space-y-0.5">
              {results.map((item, i) => (
                <Link
                  key={item.href}
                  to={item.href.split("#")[0] as "/"}
                  hash={item.href.split("#")[1]}
                  onClick={() => {
                    setQuery("");
                    onNavigate?.();
                  }}
                  style={{ fontSize: "var(--nav-item-size, 15px)" }}
                  className={cn(
                    "flex items-center justify-between rounded-md px-2.5 py-[var(--nav-row-pad,8px)] font-medium",
                    i === cursor ? "bg-primary text-primary-fg" : "text-ink-fg/80 hover:bg-white/10",
                  )}
                >
                  <span>{item.name}</span>
                  <span className="text-[11px] opacity-70">{item.group}</span>
                </Link>
              ))}
            </div>
          ) : (
            <p className="px-2.5 py-3 text-sm text-ink-muted">No screen matches.</p>
          )
        ) : (
          <>
            {groups.filter((g) => g.single).map((g) => (
              <Link
                key={g.title}
                to={g.items[0]!.href as "/"}
                onClick={onNavigate}
                style={{ fontSize: "var(--nav-group-size, 16px)" }}
                className={cn(
                  "mb-[var(--nav-row-pad,8px)] flex items-center gap-3 rounded-lg px-2.5 py-[var(--nav-row-pad,8px)] font-medium",
                  active(g.items[0]!.href) ? "bg-primary text-primary-fg" : "text-ink-fg hover:bg-white/10",
                )}
              >
                <g.icon className="h-[18px] w-[18px] shrink-0" />
                {g.title}
              </Link>
            ))}

            {pins.length ? (
              <div className="mb-2">
                <div className="px-2.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">Pinned</div>
                <div className="grid grid-cols-2 gap-1.5 px-1">
                  {pins.map((href) => {
                    const item = byHref.get(href);
                    if (!item) return null;
                    return (
                      <span key={href} className={cn("group/chip relative flex min-w-0 items-center justify-center rounded-full", active(href) ? "bg-primary text-primary-fg" : "bg-white/10 text-ink-fg/90 hover:bg-white/15")}>
                        <Link to={href as "/"} onClick={onNavigate} style={{ fontSize: `${pinnedFontPx(item.name, look.itemPx, look.width)}px` }} className="block min-w-0 max-w-full overflow-hidden whitespace-nowrap px-2.5 py-1.5 text-center">
                          {item.name}
                        </Link>
                        <button
                          type="button"
                          onClick={() => flip(href)}
                          aria-label={`Unpin ${item.name}`}
                          title="Remove from the pinned row"
                          className="absolute right-1 top-1/2 inline-flex -translate-y-1/2 rounded-full bg-black/40 p-0.5 opacity-0 hover:bg-black/60 focus:opacity-100 group-hover/chip:opacity-100"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {full ? <p className="px-2.5 pb-2 text-sm text-warn">The pinned row holds {MAX_PINS} screens. Unpin one first.</p> : null}

            <div className="space-y-0.5">
              {groups.filter((g) => !g.single).map((g) => {
                const open = openTitle === g.title;
                const has = g.items.some((i) => active(i.href));
                let lastSection: string | undefined;
                return (
                  <div key={g.title} className={cn(g.danger && "mt-3 border-t border-white/10 pt-2")}>
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => setOpenTitle(open ? undefined : g.title)}
                      style={{ fontSize: "var(--nav-group-size, 16px)" }}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-lg px-2.5 py-[var(--nav-row-pad,8px)] text-left font-medium hover:bg-white/10",
                        g.danger ? "text-red-300" : has ? "text-ink-fg" : "text-ink-fg/90",
                      )}
                    >
                      <g.icon className={cn("h-[18px] w-[18px] shrink-0", has && !g.danger && "text-primary")} />
                      <span className="flex-1">{g.title}</span>
                      <ChevronRight className={cn("h-3.5 w-3.5 opacity-60 transition-transform", open && "rotate-90")} />
                    </button>
                    {open ? (
                      <div className="mb-1.5 ml-[18px] space-y-0.5 border-l border-white/10 pl-3">
                        {g.items.map((item) => {
                          const heading = item.section && item.section !== lastSection ? item.section : null;
                          lastSection = item.section;
                          return (
                            <div key={item.href}>
                              {heading ? <div className="px-2.5 pb-0.5 pt-2 text-[10px] font-semibold uppercase tracking-wider text-ink-muted">{heading}</div> : null}
                              {row(item, label(item))}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </nav>
    </div>
  );
}
