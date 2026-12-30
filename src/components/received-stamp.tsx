import { useLayoutEffect, useRef } from "react";
import { PAID_VIEW_W, paidSizeMm, paidView, placePaidStamp, stampDateText, type PaidPlace, type PaidStampOpts } from "@/lib/paid-stamp";

const rectOf = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

/**
 * Fix 673: put the PAID stamp inside the item table. Re-measures export clones as well as live previews; cloned HTML has no React effects.
 * The place, the nudge and the size come from the stamp's own data attributes; the result is held inside the table.
 */
export function positionReceivedStamp(stamp: SVGSVGElement): boolean {
  const page = stamp.closest<HTMLElement>("article.invoice-page");
  if (!page) return false;
  const table = page.querySelector<HTMLTableElement>(".invoice-a4-table, table.g-body");
  const body = table?.tBodies[0];
  const description = page.querySelector<HTMLElement>("[data-received-description], table.g-body .g-desc, table.g-body .gp-desc");
  const cell = description?.closest("td, th");
  if (!table || !body || !cell) return false;
  const box = page.getBoundingClientRect();
  const column = rectOf(cell);
  const holder = table.closest(".g-items") || body;
  let area = rectOf(holder);
  // Classic tables keep the totals rows in the same body: the items area ends at the filler row (or at the first totals row).
  const rows = Array.from(body.rows);
  const stop = rows.findIndex((row) => /invoice-(a4-fill|col-total|foot)/.test(row.className));
  const itemRows = stop >= 0 ? rows.slice(0, stop) : rows;
  const fill = stop >= 0 && /invoice-a4-fill/.test(rows[stop].className) ? rows[stop] : null;
  if (!table.closest(".g-items") && itemRows.length) {
    const first = itemRows[0].getBoundingClientRect(), end = (fill || rows[stop] || itemRows[itemRows.length - 1]).getBoundingClientRect();
    area = { left: area.left, width: area.width, top: first.top, height: (fill ? end.bottom : stop >= 0 ? end.top : end.bottom) - first.top };
  }
  const mm = box.width / 210;
  let contentBottom = 0;
  for (const row of itemRows) if ((row.textContent || "").trim()) contentBottom = Math.max(contentBottom, row.getBoundingClientRect().bottom);
  const num = (name: string) => Number(stamp.getAttribute(name)) || 0;
  const place = (stamp.getAttribute("data-stamp-place") || "desc") as PaidPlace;
  const stampH = num("data-stamp-h") * mm;
  // Inside the items area; a table too short for the stamp lets it use the whole table instead.
  const wholeTable = rectOf(table.closest(".g-items") || table);
  const region = area.height >= stampH ? { left: wholeTable.left, width: wholeTable.width, top: area.top, height: area.height } : wholeTable;
  const at = placePaidStamp({
    place, table: region, area, column,
    stampW: num("data-stamp-w") * mm, stampH: num("data-stamp-h") * mm, tiltDeg: num("data-stamp-tilt"),
    dx: num("data-stamp-dx") * mm, dy: num("data-stamp-dy") * mm, pad: 2 * mm, contentBottom: contentBottom || undefined,
  });
  stamp.style.left = `${(100 * (at.x - box.left)) / box.width}%`;
  stamp.style.top = `${(100 * (at.y - box.top)) / box.height}%`;
  stamp.style.visibility = "visible";
  return true;
}

/** Absolute overlay: measuring the existing cells never changes the invoice's page budget. */
export function PaidStamp({ config, date, arabicOk }: { config: PaidStampOpts; date: string; arabicOk: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const stamp = ref.current, page = stamp?.closest<HTMLElement>("article.invoice-page");
    if (!stamp || !page) return;
    let active = true;
    const place = () => {
      if (!active) return;
      positionReceivedStamp(stamp);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(page);
    const table = page.querySelector(".invoice-a4-table, table.g-body");
    if (table) observer.observe(table);
    const column = page.querySelector("[data-received-description], table.g-body .g-desc, table.g-body .gp-desc")?.closest("td, th");
    if (column) observer.observe(column);
    window.addEventListener("beforeprint", place);
    window.addEventListener("resize", place);
    void document.fonts?.ready.then(place);
    return () => { active = false; observer.disconnect(); window.removeEventListener("beforeprint", place); window.removeEventListener("resize", place); };
  });
  const dateText = config.date ? stampDateText(date) : "";
  const arabic = config.arabic && arabicOk;
  const view = paidView(Boolean(dateText), arabic);
  const size = paidSizeMm(config.sizePct, Boolean(dateText), arabic);
  const font = "Arial, Helvetica, sans-serif";
  return (
    <svg ref={ref} data-received-stamp="1" data-paid-stamp="1" role="img" aria-label={dateText ? `Paid ${dateText}` : "Paid"} viewBox={`0 0 ${PAID_VIEW_W} ${view.h}`}
      data-stamp-place={config.place} data-stamp-dx={config.xMm} data-stamp-dy={config.yMm} data-stamp-w={size.w} data-stamp-h={size.h} data-stamp-tilt={config.tiltDeg}
      style={{ position: "absolute", width: `${size.w}mm`, height: `${size.h}mm`, visibility: "hidden", transform: `translate(-50%, -50%) rotate(${config.tiltDeg}deg)`, color: "#c0262d", opacity: config.strengthPct / 100, pointerEvents: "none", zIndex: 2, overflow: "visible", printColorAdjust: "exact" }}>
      {config.uneven ? (
        <defs>
          <filter id="sjmr-paid-ink" x="-2%" y="-2%" width="104%" height="104%" colorInterpolationFilters="sRGB">
            <feTurbulence type="fractalNoise" baseFrequency="1.1" numOctaves="2" seed="9" result="g" />
            <feColorMatrix in="g" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 9 0 0 0 -2.6" result="holes" />
            <feTurbulence type="fractalNoise" baseFrequency="0.03" numOctaves="2" seed="21" result="p" />
            <feColorMatrix in="p" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 2.6 0 0 0 0.05" result="patch" />
            <feComposite in="SourceGraphic" in2="holes" operator="in" result="a" />
            <feComposite in="a" in2="patch" operator="in" />
          </filter>
        </defs>
      ) : null}
      <g filter={config.uneven ? "url(#sjmr-paid-ink)" : undefined}>
        <rect x="3" y="3" width="194" height={view.h - 6} rx="7" fill="none" stroke="currentColor" strokeWidth="3.4" />
        <rect x="10" y="10" width="180" height={view.h - 20} rx="3" fill="none" stroke="currentColor" strokeWidth="1.1" />
        <text x="100" y={view.paidY} textAnchor="middle" fill="currentColor" style={{ fontFamily: font, fontWeight: 900, fontSize: 46, letterSpacing: 7 }}>PAID</text>
        {view.lineY ? <line x1="26" y1={view.lineY} x2="174" y2={view.lineY} stroke="currentColor" strokeWidth="1.1" /> : null}
        {arabic ? <text x="100" y={view.arabicY} textAnchor="middle" direction="rtl" fill="currentColor" style={{ fontFamily: font, fontWeight: 800, fontSize: 17 }}>مدفوع</text> : null}
        {dateText ? <text x="100" y={view.dateY} textAnchor="middle" fill="currentColor" style={{ fontFamily: font, fontWeight: 700, fontSize: 14, letterSpacing: 2.2 }}>{dateText}</text> : null}
      </g>
    </svg>
  );
}
