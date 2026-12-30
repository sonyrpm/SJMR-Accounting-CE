import { searchPartyHint } from "@/lib/party-contact";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Input } from "@/components/ui";
import { focusNextControl } from "@/lib/shortcuts";

type MenuPos = { top: number; left: number; width: number; maxHeight: number };

export function SearchSelect<T extends { id: string }>({
  items,
  value,
  onChange,
  placeholder,
  getLabel,
  getHint,
  singleLineHint = false,
  getCode,
  getMeta,
  emptyItems,
  emptyNote,
  disabled,
  displayValue,
  preserveTextUntilPick = false,
  onQueryCommit,
  onQueryChange,
  onSearch,
  searching = false,
  searchError = "",
  lineField,
  autoAdvance = true,
  onEnterAdvance,
  onCreate,
  createLabel = "Add",
  getCreateName,
  extraCreate,
  onUseText,
}: {
  items: T[];
  value: string;
  onChange: (id: string, item?: T) => void;
  placeholder?: string;
  getLabel: (item: T) => string;
  getHint?: (item: T) => string;
  singleLineHint?: boolean;
  getCode?: (item: T) => string;
  /** Fix 122: text at the right of each option, for example the balance. */
  getMeta?: (item: T) => string;
  /** Fix 122: shown instead of `items` while nothing is typed (for example the parties with a recent bill). Typing searches `items`. */
  emptyItems?: T[];
  /** Fix 217: one line above the short list (while nothing is typed) saying what it is and that typing searches everything. */
  emptyNote?: string;
  disabled?: boolean;
  displayValue?: string;
  /** Keep imported text/selection while filtering; only an explicit option pick replaces it. */
  preserveTextUntilPick?: boolean;
  onQueryCommit?: (q: string) => void;
  onQueryChange?: (q: string) => void;
  /** Debounced remote query. Typed text is not a selection. */
  onSearch?: (query: string) => void;
  searching?: boolean;
  searchError?: string;
  lineField?: string;
  autoAdvance?: boolean;
  /** When set, Enter moves here instead of the next field. Other screens stay on Tab order. */
  onEnterAdvance?: () => void;
  /** Explicit action only; typing/Enter retains the existing free-text behaviour. */
  onCreate?: (name: string) => void;
  createLabel?: string;
  getCreateName?: (item: T) => string;
  /** Fix 460: a second create option under the first one (for example "Add as service item"). */
  extraCreate?: { label: string; onCreate: (name: string) => void };
  /** Fix 465: when a line already has an item and the text is changed, offer to keep the item and print the typed text on this line only. */
  onUseText?: (text: string) => void;
}) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const listId = useId();
  const [hi, setHi] = useState(0);
  const [menuPos, setMenuPos] = useState<MenuPos | null>(null);
  // Fix 465: the box keeps its text when it is clicked. `touched` = the user typed since the box got focus;
  // `navigated` = the user moved through the list with the arrow keys. Nothing is picked without one of them.
  const [touched, setTouched] = useState(false);
  const [navigated, setNavigated] = useState(false);
  const live = useRef({ q: "", touched: false, open: false });
  const justFocused = useRef(false);
  const blurTimer = useRef<number | null>(null);
  const blurStep = useRef<(() => void) | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const selected = items.find((i) => i.id === value);
  const remote = Boolean(onSearch);
  // A scanned line (preserveTextUntilPick) filters by its kept text from the first moment, as before.
  const search = touched || preserveTextUntilPick ? q : "";
  const filtered = useMemo(() => {
    const first = (list: T[]) => {
      if (touched || !selected) return list;
      return [selected, ...list.filter((i) => i.id !== selected.id)];
    };
    if (remote) return first(items).slice(0, 80);
    const s = search.trim().toLowerCase();
    if (!s && emptyItems) return first(emptyItems).slice(0, 80);
    const match = (item: T) =>
      `${getCode?.(item) || ""} ${getLabel(item)} ${getHint?.(item) || ""} ${searchPartyHint(item) || ""}`.toLowerCase().includes(s);
    if (!s) return first(items).slice(0, 80);
    return items.filter(match).slice(0, 80);
  }, [items, emptyItems, search, touched, selected, getLabel, getHint, getCode, remote]);
  live.current = { q, touched, open };
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;

  useEffect(() => {
    if (!onSearchRef.current || !open) return;
    const timer = window.setTimeout(() => onSearchRef.current?.(search), 200);
    return () => window.clearTimeout(timer);
  }, [search, open]);

  useEffect(() => {
    setHi(0);
  }, [q, open]);

  const placeMenu = () => {
    const el = wrapRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const width = Math.min(Math.max(r.width, 460), Math.max(220, window.innerWidth - 16));
    const maxH = 288;
    const gap = 4;
    const spaceBelow = window.innerHeight - r.bottom - 8;
    const spaceAbove = r.top - 8;
    const openUp = spaceBelow < 160 && spaceAbove > spaceBelow;
    let left = r.left;
    if (left + width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - width - 8);
    if (left < 8) left = 8;
    const maxHeight = Math.min(maxH, Math.max(140, openUp ? spaceAbove : spaceBelow));
    const top = openUp ? Math.max(8, r.top - gap - maxHeight) : r.bottom + gap;
    setMenuPos({ top, left, width, maxHeight });
  };

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    placeMenu();
    const onReposition = () => placeMenu();
    window.addEventListener("resize", onReposition);
    window.addEventListener("scroll", onReposition, true);
    // Fix 855: the page above can grow while the list is open (the customer row arrives); keep the list under its box
    const grown = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onReposition);
    grown?.observe(document.body);
    return () => {
      grown?.disconnect();
      window.removeEventListener("resize", onReposition);
      window.removeEventListener("scroll", onReposition, true);
    };
  }, [open, filtered.length]);

  useEffect(() => {
    if (!open) return;
    const node = menuRef.current?.querySelector('[aria-selected="true"]');
    node?.scrollIntoView({ block: "nearest" });
  }, [hi, open]);

  const current = displayValue || (selected ? getLabel(selected) : "");
  const shown = open ? q : current || q;
  const typed = touched || preserveTextUntilPick ? q.trim() : "";
  const sameName = (item: T) => (getCreateName ? getCreateName(item) : getLabel(item)).trim().toLowerCase() === typed.toLowerCase();
  const canAdd = Boolean(typed) && !searching && !searchError && !items.some(sameName);
  const showUseText = Boolean(onUseText && value && typed && typed !== current.trim());
  // Fix 467: the typed name can go on the line as text only (no item), also over a chosen item, when the screen allows it
  const showTypeText = Boolean(onQueryCommit && typed && !preserveTextUntilPick && typed !== current.trim());
  const reset = () => {
    setQ("");
    setTouched(false);
    setNavigated(false);
  };

  const pick = (item: T, fromEnter = false) => {
    onChange(item.id, item);
    reset();
    setOpen(false);
    if (fromEnter && onEnterAdvance) {
      window.setTimeout(() => onEnterAdvance(), 10);
      return;
    }
    if (autoAdvance) {
      window.setTimeout(() => {
        const input = wrapRef.current?.querySelector("input");
        if (input) focusNextControl(input);
      }, 10);
    }
  };

  const commitQuery = () => {
    if (!preserveTextUntilPick && onQueryCommit && q.trim()) onQueryCommit(q.trim());
    reset();
    setOpen(false);
  };

  const menu =
    open && menuPos && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={menuRef}
            className="search-select-menu"
            role="listbox"
            id={listId}
            data-search-menu="1"
            onMouseDown={(e) => e.preventDefault()}
            style={{
              top: menuPos.top,
              left: menuPos.left,
              width: menuPos.width,
              maxHeight: menuPos.maxHeight,
            }}
          >
            {emptyNote && emptyItems && !typed && !searchError ? (
              <div className="search-select-empty" data-search-note="">{emptyNote}</div>
            ) : null}
            {searchError ? (
              <div className="search-select-empty">{searchError}</div>
            ) : filtered.length ? (
              filtered.map((item, idx) => {
                const code = getCode?.(item)?.trim() || "";
                const name = getLabel(item);
                const partyHint = searchPartyHint(item);
                const hint = partyHint ?? getHint?.(item) ?? "";
                const meta = getMeta?.(item) || "";
                const isCurrent = !touched && item.id === value;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    id={`${listId}-${idx}`}
                    aria-selected={idx === hi && (touched || navigated || preserveTextUntilPick)}
                    data-current={isCurrent ? "" : undefined}
                    className={`search-select-option${isCurrent ? " search-select-current" : ""}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setHi(idx)}
                    onClick={() => pick(item)}
                  >
                    {code ? <span className="search-opt-code">{code}</span> : null}
                    <span className="search-opt-name">{name}</span>
                    {hint ? <span className={`search-opt-hint${partyHint !== null || singleLineHint ? " search-opt-party" : ""}`} title={partyHint !== null || singleLineHint ? hint : undefined}>{hint}</span> : null}
                    {meta ? <span className="search-opt-meta">{meta}</span> : null}
                    {isCurrent ? <span className="search-opt-current" aria-label="Current choice">✓ Current</span> : null}
                  </button>
                );
              })
            ) : (
              <div className="search-select-empty">{searching ? "Searching…" : typed && onQueryCommit && !preserveTextUntilPick && !value ? "Enter to use this text" : "No match"}</div>
            )}
            {showUseText ? (
              <button type="button" className="search-select-option text-primary" data-use-text="" onMouseDown={e => e.preventDefault()} onClick={() => { const text = typed; reset(); setOpen(false); onUseText!(text); }}>
                Use “{typed}” on this line only (keeps {current})
              </button>
            ) : null}
            {showTypeText ? (
              <button type="button" className="search-select-option text-primary" data-type-text="" onMouseDown={e => e.preventDefault()} onClick={() => commitQuery()}>
                Text only “{typed}” (no item)
              </button>
            ) : null}
            {onCreate && canAdd ? (
              <button type="button" className="search-select-option text-primary" data-create="" onMouseDown={e => e.preventDefault()} onClick={() => { const name = typed; reset(); setOpen(false); onCreate(name); }}>
                {createLabel} “{typed}”
              </button>
            ) : null}
            {onCreate && extraCreate && canAdd ? (
              <button type="button" className="search-select-option text-primary" data-extra-create="" onMouseDown={e => e.preventDefault()} onClick={() => { const name = typed; reset(); setOpen(false); extraCreate.onCreate(name); }}>
                {extraCreate.label} “{typed}”
              </button>
            ) : null}
          </div>,
          document.body,
        )
      : null;

  return (
    <div className="relative" data-search-select="" ref={wrapRef}>
      <Input
        disabled={disabled}
        placeholder={placeholder || "Search"}
        value={shown}
        data-line-field={lineField}
        role="combobox"
        aria-expanded={Boolean(menu)}
        aria-controls={menu ? listId : undefined}
        aria-activedescendant={menu && !searchError && filtered[hi] && (touched || navigated || preserveTextUntilPick) ? `${listId}-${hi}` : undefined}
        aria-autocomplete="list"
        autoComplete="off"
        onChange={(e) => {
          setQ(e.target.value);
          setTouched(true);
          setNavigated(false);
          onQueryChange?.(e.target.value);
          setOpen(true);
          // Fix 465: a box with no choice yet clears at once (old way); a box that holds a choice keeps it until the user
          // picks something else, or leaves the box empty (see onBlur), so a slip of the keyboard never loses the item.
          if (!e.target.value && !preserveTextUntilPick && !value) onChange("");
        }}
        onFocus={(e) => {
          // Coming back before the last "leave" step ran: that step must not reset what is being typed now.
          // Its keep / clear / use-text decision still runs, now, before the new visit starts.
          if (blurTimer.current !== null) {
            window.clearTimeout(blurTimer.current);
            blurTimer.current = null;
            const step = blurStep.current;
            blurStep.current = null;
            step?.();
          }
          setOpen(true);
          setTouched(false);
          setNavigated(false);
          setHi(0);
          if (preserveTextUntilPick) {
            setQ(shown);
            return;
          }
          // Fix 465: keep the name in the box and select it, so it can be copied, edited, or replaced by typing.
          setQ(current);
          justFocused.current = true;
          // The box already shows this name (closed box = current choice), so selecting now is safe and immediate.
          e.currentTarget.select();
        }}
        onMouseUp={(e) => {
          // The click that gave the focus would otherwise put the caret in and undo the selection; later clicks place the caret.
          if (justFocused.current) {
            justFocused.current = false;
            e.preventDefault();
          }
        }}
        onBlur={() => {
          justFocused.current = false;
          const now = { ...live.current };
          const decide = () => {
            if (!preserveTextUntilPick && now.open && now.touched) {
              const text = now.q.trim();
              if (!text && value) onChange("");
              else if (text && !value && onQueryCommit) onQueryCommit(text);
              // Changed text on a box that holds a choice and no pick = the choice stays as it was.
            }
          };
          blurStep.current = decide;
          blurTimer.current = window.setTimeout(() => {
            blurTimer.current = null;
            blurStep.current = null;
            // Read again at the end: a click on a menu row (pick / add / use text) inside these 180 ms already closed the box.
            const later = live.current;
            if (later.open) {
              now.q = later.q;
              now.touched = later.touched;
              decide();
            }
            reset();
            setOpen(false);
          }, 180);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setNavigated(true);
            // The first Arrow down marks the first row (nothing is marked until the user types or moves).
            if (!navigated && !typed) setHi(0);
            else setHi((i) => Math.min(Math.max(filtered.length - 1, 0), i + 1));
            return;
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
            setNavigated(true);
            setHi((i) => Math.max(0, i - 1));
            return;
          }
          if (e.key === "Enter") {
            // Fix 465: Enter picks a row only when the user typed or chose it with the arrows; it never fills a box by itself.
            const chose = preserveTextUntilPick || navigated || Boolean(typed);
            if (open && filtered[hi] && chose) {
              e.preventDefault();
              e.stopPropagation();
              pick(filtered[hi]!, true);
              return;
            }
            if (!preserveTextUntilPick && open && !chose) {
              e.preventDefault();
              e.stopPropagation();
              reset();
              setOpen(false);
              // A box that already holds a choice keeps it and moves on; an empty box stays empty and stays here.
              if (value || current) {
                const input = e.currentTarget;
                window.setTimeout(() => {
                  if (onEnterAdvance) onEnterAdvance();
                  else focusNextControl(input);
                }, 10);
              }
              return;
            }
            if (!preserveTextUntilPick && open && onQueryCommit && typed && !value) {
              e.preventDefault();
              e.stopPropagation();
              commitQuery();
              const input = e.currentTarget;
              window.setTimeout(() => {
                if (onEnterAdvance) onEnterAdvance();
                else focusNextControl(input);
              }, 10);
              return;
            }
            if (onEnterAdvance && !open) {
              e.preventDefault();
              onEnterAdvance();
            }
            return;
          }
          if (e.key === "Escape") {
            e.preventDefault();
            setOpen(false);
            reset();
            return;
          }
          if (!preserveTextUntilPick && e.key === "Tab" && open && filtered[hi] && (typed || navigated)) {
            pick(filtered[hi]!);
          }
        }}
      />
      {menu}
    </div>
  );
}
