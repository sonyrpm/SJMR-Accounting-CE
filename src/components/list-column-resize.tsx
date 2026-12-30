import {
  Children,
  isValidElement,
  useEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { MoveHorizontal } from "lucide-react";
import { boundCompany } from "@/lib/company-binding";
import { useApp } from "@/lib/use-app";

type Resize = (width: number, original: number[]) => void;
type Drag = {
  pointer: number;
  x: number;
  edge: number;
  top: number;
  height: number;
  direction: number;
  width: number;
  original: number[];
};

export function ListColumnGrip({
  label,
  min = 48,
  max = 800,
  onResize,
}: {
  label: string;
  min?: number;
  max?: number;
  onResize: Resize;
}) {
  const drag = useRef<Drag | null>(null);
  const [guide, setGuide] = useState<{ left: number; top: number; height: number } | null>(null);
  const clamp = (width: number) => Math.round(Math.max(min, Math.min(max, width)));

  function measure(grip: HTMLButtonElement) {
    const cell = grip.closest("th");
    const row = cell?.parentElement;
    if (!cell || !(row instanceof HTMLTableRowElement)) return;
    return { cell, original: Array.from(row.cells, (header) => header.getBoundingClientRect().width) };
  }

  function start(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary) return;
    const measured = measure(event.currentTarget);
    const table = measured?.cell.closest("table");
    if (!measured || !table) return;

    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const { cell, original } = measured;
    const rect = cell.getBoundingClientRect();
    const direction = getComputedStyle(cell).direction === "rtl" ? -1 : 1;
    const edge = direction === 1 ? rect.right : rect.left;
    const height = Math.min(table.getBoundingClientRect().bottom, window.innerHeight) - rect.top;
    drag.current = { pointer: event.pointerId, x: event.clientX, edge, top: rect.top, height, direction, width: rect.width, original };
    setGuide({ left: edge, top: rect.top, height });
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    const width = clamp(active.width + (event.clientX - active.x) * active.direction);
    setGuide({
      left: active.edge + (width - active.width) * active.direction,
      top: active.top,
      height: active.height,
    });
  }

  function finish(event: PointerEvent<HTMLButtonElement>, save: boolean) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    drag.current = null;
    setGuide(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    const dx = event.clientX - active.x;
    if (save && Math.abs(dx) >= 2) onResize(clamp(active.width + dx * active.direction), active.original);
  }

  return (
    <>
      <button
        type="button"
        className="sjmr-column-grip"
        data-resizing={guide ? "" : undefined}
        aria-label={`Resize ${label || "Actions"} column`}
        title="Drag to resize"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={(event) => finish(event, true)}
        onPointerCancel={(event) => finish(event, false)}
        onLostPointerCapture={(event) => finish(event, false)}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape" && drag.current) {
            const pointer = drag.current.pointer;
            drag.current = null;
            setGuide(null);
            if (event.currentTarget.hasPointerCapture(pointer)) event.currentTarget.releasePointerCapture(pointer);
            event.stopPropagation();
          }
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          const measured = measure(event.currentTarget);
          if (!measured) return;
          event.preventDefault();
          event.stopPropagation();
          const direction = getComputedStyle(measured.cell).direction === "rtl" ? -1 : 1;
          const delta = event.key === "ArrowRight" ? 1 : -1;
          onResize(clamp(measured.original[measured.cell.cellIndex] + delta * direction * (event.shiftKey ? 32 : 8)), measured.original);
        }}
      >
        <MoveHorizontal size={14} aria-hidden="true" />
      </button>
      {guide && createPortal(<div className="sjmr-column-guide" style={guide} aria-hidden="true" />, document.body)}
    </>
  );
}

function readWidths(key: string, count: number) {
  try {
    const widths: unknown = JSON.parse(localStorage.getItem(key) || "null");
    if (Array.isArray(widths) && widths.length === count && widths.every((width) => Number.isFinite(width) && width > 0)) {
      return widths as number[];
    }
  } catch {
    // Width changes still work when browser storage is unavailable.
  }
  return null;
}

type Headers = { cells: HTMLTableCellElement[]; labels: string[]; signature: string };

/** Screen tables with their own markup retain their existing columns until the first drag. */
export function ResizableListTable({
  listId,
  children,
  className,
  style,
  ...props
}: ComponentPropsWithoutRef<"table"> & { listId: string }) {
  const { staff } = useApp();
  const company = boundCompany();
  const table = useRef<HTMLTableElement>(null);
  const [headers, setHeaders] = useState<Headers | null>(null);
  const [saved, setSaved] = useState<{ key: string; widths: number[] | null } | null>(null);
  const key = headers && JSON.stringify(["sjmr-list-widths:v1", company, staff?.user_id || "local", listId, headers.signature]);
  const count = headers?.cells.length ?? 0;

  useEffect(() => {
    const header = table.current?.tHead?.rows;
    const row = header?.[header.length - 1];
    const cells = row ? Array.from(row.cells) : [];
    // A grouped heading has no single column edge.
    if (cells.length < 2 || cells.some((cell) => cell.colSpan !== 1 || cell.rowSpan !== 1)) {
      if (headers) setHeaders(null);
      return;
    }
    const labels = cells.map((cell, index) => {
      const heading = (cell.textContent || "").replace(/\s*[↑↓⇅]\s*/g, " ").trim();
      return heading || (cell.querySelector('input[type="checkbox"]') ? "Selection" : index === cells.length - 1 ? "Actions" : `Column ${index + 1}`);
    });
    const signature = JSON.stringify(labels);
    if (headers?.signature !== signature || cells.some((cell, index) => cell !== headers.cells[index])) {
      setHeaders({ cells, labels, signature });
    }
  }, [children, headers]);

  useEffect(() => {
    setSaved(key ? { key, widths: readWidths(key, count) } : null);
  }, [key, count]);

  const widths = saved?.key === key ? saved?.widths : null;
  const body = Children.toArray(children).filter(
    (child) => !widths || !isValidElement(child) || child.type !== "colgroup",
  );

  return (
    <table
      {...props}
      ref={table}
      className={`sjmr-resizable-list-table ${className || ""}`}
      data-manual-columns={widths ? "" : undefined}
      style={widths ? { ...style, width: widths.reduce((sum, width) => sum + width, 0) } : style}
    >
      {widths && <colgroup>{widths.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>}
      {body}
      {key && headers?.cells.map((cell, index) => createPortal(
        <ListColumnGrip
          label={headers.labels[index]}
          onResize={(width, original) => {
            const next = original.map((prior, column) => column === index ? width : Math.round(prior));
            setSaved({ key, widths: next });
            try {
              localStorage.setItem(key, JSON.stringify(next));
            } catch {
              // Session-only change.
            }
          }}
        />,
        cell,
        String(index),
      ))}
    </table>
  );
}
