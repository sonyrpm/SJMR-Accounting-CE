import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const LIST_MENU_BUILD = "sjmr-list-menu-v1";

export type RowMenuItem = {
  key: string;
  label: string;
  hidden?: boolean;
  disabled?: boolean;
  title?: string;
  destructive?: boolean;
  href?: string;
  onSelect?: () => void | Promise<unknown>;
};

type OpenState = { id: string; close: () => void };
let openMenu: OpenState | null = null;

function visibleItems(items: RowMenuItem[]) {
  return items.filter((item) => item && !item.hidden);
}

export function RowMenu({
  label,
  items,
  align = "end",
}: {
  label: string;
  items: Array<RowMenuItem | null | false | undefined>;
  align?: "end" | "start";
}) {
  const list = visibleItems(items.filter(Boolean) as RowMenuItem[]);
  const reactId = useId();
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState(false); // Fix 285: on a phone the menu is a bottom sheet
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | HTMLAnchorElement | null>>([]);

  function close(restore = false) {
    setOpen(false);
    if (openMenu?.id === reactId) openMenu = null;
    if (restore) triggerRef.current?.focus();
  }

  function place() {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = 240;
    const left = align === "end" ? Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width)) : Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const estimated = Math.min(360, 12 + list.length * 36);
    const below = rect.bottom + 6;
    const top = below + estimated > window.innerHeight - 8 ? Math.max(8, rect.top - estimated - 6) : below;
    setPos({ top, left });
  }

  function openMenuNow() {
    if (openMenu && openMenu.id !== reactId) openMenu.close();
    place();
    setSheet(typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(max-width: 640px)").matches);
    setOpen(true);
    openMenu = { id: reactId, close: () => setOpen(false) };
  }

  useEffect(() => {
    if (!open) return;
    place();
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
      if (openMenu?.id === reactId) openMenu = null;
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        close(true);
      }
    };
    const onScroll = () => place();
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    const first = itemRefs.current.find((node) => node && !node.hasAttribute("disabled"));
    first?.focus();
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
      if (openMenu?.id === reactId) openMenu = null;
    };
    // place uses the current item count
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, reactId, list.length]);

  if (!list.length) return null;

  function onItemKey(event: React.KeyboardEvent, index: number) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const dir = event.key === "ArrowDown" ? 1 : -1;
      const count = Math.max(list.length, itemRefs.current.length);
      for (let step = 1; step <= count; step++) {
        const next = (index + dir * step + count) % count;
        const node = itemRefs.current[next];
        if (node && !node.hasAttribute("disabled")) {
          node.focus();
          break;
        }
      }
    }
    if (event.key === "Tab") close(false);
  }

  async function run(item: RowMenuItem) {
    if (item.disabled) return;
    close(false);
    if (item.onSelect) await item.onSelect();
  }

  // Fix 285: the document of a phone card can be opened from the sheet (the card's own link)
  const cardLink = open && sheet ? triggerRef.current?.closest("[data-phone-card]")?.querySelector<HTMLAnchorElement>("a[href]") || null : null;
  const shown: RowMenuItem[] = sheet && cardLink ? [{ key: "__open", label: "Open", onSelect: () => cardLink.click() }, ...list] : list;
  const sheetTitle = label.replace(/^Actions for /, "");
  const menu = open ? (
    <>
    {sheet ? <div className="ph-sheet-dim" aria-hidden="true" /> : null}
    <div
      ref={menuRef}
      role="menu"
      data-row-menu=""
      className={sheet ? "ph-sheet" : "fixed z-[80] max-h-[70vh] w-60 overflow-y-auto rounded-lg border border-border bg-surface py-1 text-sm shadow-lg"}
      style={sheet ? undefined : { top: pos.top, left: pos.left }}
    >
      {sheet ? (
        <>
          <div className="ph-sheet-grip" aria-hidden="true" />
          <div className="ph-sheet-title">{sheetTitle}</div>
        </>
      ) : null}
      {shown.map((item, index) => {
        const showRule = item.destructive && shown.slice(0, index).some((row) => !row.destructive);
        const className = sheet
          ? `ph-sheet-item ${item.destructive ? "text-danger" : "text-fg"}`
          : `flex w-full items-center px-3 py-2 text-left hover:bg-sunken focus-visible:bg-sunken focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] disabled:opacity-50 ${item.destructive ? "text-danger" : "text-fg"}`;
        const node = item.href && !item.disabled ? (
          <a
            key={item.key}
            ref={(node) => { itemRefs.current[index] = node; }}
            role="menuitem"
            href={item.href}
            title={item.title}
            className={className}
            onKeyDown={(event) => onItemKey(event, index)}
            onClick={(event) => {
              event.stopPropagation();
              close(false);
            }}
          >
            {item.label}
          </a>
        ) : (
          <button
            key={item.key}
            ref={(node) => { itemRefs.current[index] = node; }}
            type="button"
            role="menuitem"
            title={item.title}
            disabled={item.disabled}
            className={className}
            onKeyDown={(event) => onItemKey(event, index)}
            onClick={(event) => {
              event.stopPropagation();
              void run(item);
            }}
          >
            {item.label}
          </button>
        );
        return (
          <div key={item.key}>
            {showRule ? <div className="my-1 border-t border-border" /> : null}
            {node}
          </div>
        );
      })}
    </div>
    </>
  ) : null;

  return (
    <div className="inline-flex justify-end" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      <button
        ref={triggerRef}
        type="button"
        data-row-menu-trigger=""
        data-build={LIST_MENU_BUILD}
        className="inline-flex h-9 w-9 items-center justify-center rounded-md text-lg leading-none text-fg hover:bg-sunken focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (open) close(false);
          else openMenuNow();
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            openMenuNow();
          }
        }}
      >
        ⋮
      </button>
      {typeof document !== "undefined" && menu ? createPortal(menu, document.body) : null}
    </div>
  );
}

export function menuStop(children: ReactNode) {
  return children;
}
