import {
  createContext,
  useContext,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";

type Dimensions = {
  span?: number;
  width?: number;
  height?: number;
  fit?: boolean;
  widths?: Record<string, number[]>;
};
type Controls = { size: Dimensions; locked: boolean; change: (next: Partial<Dimensions>) => void };
const Context = createContext<Controls | null>(null);
export const useDashboardDimensions = () => useContext(Context);

function readSize(key: string): Dimensions {
  try {
    return JSON.parse(localStorage.getItem(key) || "{}") || {};
  } catch {
    return {};
  }
}

function drag(
  event: PointerEvent<HTMLElement>,
  move: (dx: number, dy: number) => void,
  end: () => void,
) {
  if (event.button !== 0) return;
  event.preventDefault();
  const grip = event.currentTarget,
    x = event.clientX,
    y = event.clientY;
  grip.setPointerCapture(event.pointerId);
  const update = (e: globalThis.PointerEvent) => move(e.clientX - x, e.clientY - y);
  const finish = () => {
    grip.removeEventListener("pointermove", update);
    grip.removeEventListener("lostpointercapture", finish);
    end();
  };
  grip.addEventListener("pointermove", update);
  grip.addEventListener("lostpointercapture", finish);
}

export function DashboardFrame({
  storageKey,
  children,
  locked,
  title,
  columns,
  ownWidth,
  className,
  style,
}: {
  storageKey: string;
  children: ReactNode;
  locked: boolean;
  title: string;
  columns: boolean;
  ownWidth: boolean;
  className: string;
  style?: CSSProperties;
}) {
  const [saved, setSaved] = useState(() => readSize(storageKey));
  const live = useRef(saved);
  const box = useRef<HTMLDivElement>(null);
  const size = locked ? {} : saved;
  const update = (patch: Partial<Dimensions>) => {
    live.current = { ...live.current, ...patch };
    setSaved(live.current);
  };
  const persist = () => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(live.current));
    } catch {
      /* Current session still works. */
    }
  };
  const change = (patch: Partial<Dimensions>) => {
    update(patch);
    persist();
  };
  const resize = (e: PointerEvent<HTMLElement>) => {
    const element = box.current!;
    const grid = element.closest<HTMLElement>("[data-dash-row]")!;
    const width = element.offsetWidth,
      height = element.offsetHeight;
    const original = live.current;
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
    drag(
      e,
      (dx, dy) =>
        update({
          ...(!ownWidth && dx !== 0
            ? {
                width: Math.min(grid.clientWidth, Math.max(180, width + dx)),
                span: Math.max(
                  2,
                  Math.min(
                    12,
                    Math.ceil(((Math.max(180, width + dx) + gap) * 12) / (grid.clientWidth + gap)),
                  ),
                ),
              }
            : { width: original.width, span: original.span }),
          height: dy === 0 ? original.height : Math.max(110, Math.min(1400, height + dy)),
        }),
      persist,
    );
  };
  return (
    <Context.Provider value={{ size, locked, change }}>
      <div
        ref={box}
        className={`dash-frame ${className}`}
        style={{
          ...style,
          ...(size.span && !ownWidth ? { gridColumn: `span ${size.span}`, width: size.width } : {}),
          height: size.height,
        }}
      >
        <div className={`dash-frame-body ${size.fit ? "dash-fit" : ""}`}>{children}</div>
        {/* CE Fix 24: only when the layout may be changed, and only while the mouse or the keyboard is on the card (styles.css) */}
        {locked ? null : <div className="dash-frame-tools">
          <button
            type="button"
            title={columns ? "Fit all visible columns to this card" : "Fit this card’s content to its width"}
            onClick={() => change({ fit: true, widths: {} })}
          >
            Auto-fit columns
          </button>
          {size.height || size.span ? (
            <button
              type="button"
              onClick={() => change({ height: undefined, span: undefined, width: undefined })}
            >
              Reset size
            </button>
          ) : null}
        </div>}
        {!locked && (
          <span
            className="dash-frame-grip"
            title={
              ownWidth
                ? "Drag to resize height. Use the right edge for width."
                : "Drag to resize card"
            }
            aria-label={`Resize ${title}`}
            onPointerDown={resize}
          >
            ◢
          </span>
        )}
      </div>
    </Context.Provider>
  );
}

export function DashboardTable({
  headings,
  children,
  name = "main",
}: {
  headings: string[];
  children: ReactNode;
  name?: string;
}) {
  const control = useDashboardDimensions();
  const [moving, setMoving] = useState<number[] | null>(null);
  const widths = moving || control?.size.widths?.[name];
  const manual = widths?.length === headings.length;
  const start = (event: PointerEvent<HTMLElement>, index: number) => {
    const header = event.currentTarget.closest("tr")!;
    const original = [...header.cells].map((cell) => cell.getBoundingClientRect().width);
    let next = original;
    drag(
      event,
      (dx) => {
        next = original.map((w, i) => (i === index ? Math.max(40, Math.min(1600, w + dx)) : w));
        setMoving(next);
      },
      () => {
        control?.change({ widths: { ...control.size.widths, [name]: next } });
        setMoving(null);
      },
    );
  };
  return (
    <div className="overflow-x-auto">
      <table
        className="dash-sized-table"
        data-fit={!manual && control?.size.fit}
        style={{ width: manual ? widths.reduce((a, b) => a + b, 0) : "100%" }}
      >
        <colgroup>
          {headings.map((h, i) => (
            <col key={h} style={{ width: manual ? widths[i] : undefined }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {headings.map((h, i) => (
              <th key={h}>
                {h}
                {control && !control.locked && (
                  <span
                    title={`Resize ${h}`}
                    className="dash-col-grip"
                    onPointerDown={(e) => start(e, i)}
                  />
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
