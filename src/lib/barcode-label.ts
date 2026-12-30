import { printHtml } from "@/lib/report-export";
import { code128Svg } from "./code128.ts";
import { isIphone } from "@/lib/iphone";

export type LabelSizeId = "65" | "48" | "24" | "12";
export type LabelPrinter = "regular" | "label";

export type LabelSize = {
  id: LabelSizeId;
  name: string;
  w: number;
  h: number;
  cols: number;
  rows: number;
  bar: number;
  font: number;
};

/** Fixed A4 sheets. A new size is another row, not a new screen. */
export const LABEL_SIZES: LabelSize[] = [
  { id: "65", name: "65 Labels (38×21mm)", w: 38, h: 21, cols: 5, rows: 13, bar: 8, font: 6 },
  { id: "48", name: "48 Labels (48×24mm)", w: 48, h: 24, cols: 4, rows: 12, bar: 9, font: 7 },
  { id: "24", name: "24 Labels (64×34mm)", w: 64, h: 34, cols: 3, rows: 8, bar: 12, font: 8 },
  { id: "12", name: "12 Labels (100×44mm)", w: 100, h: 44, cols: 2, rows: 6, bar: 16, font: 10 },
];

export type LabelFieldFlags = {
  salePrice: boolean;
  companyName: boolean;
  itemName: boolean;
  discount: boolean;
  serial: boolean;
};

export type BarcodePrefs = {
  printer: LabelPrinter;
  size: LabelSizeId;
  fields: LabelFieldFlags;
};

export function defaultBarcodePrefs(): BarcodePrefs {
  return {
    printer: "regular",
    size: "48",
    fields: { salePrice: false, companyName: false, itemName: false, discount: false, serial: false },
  };
}

export function parseBarcodePrefs(raw: string | null | undefined): BarcodePrefs {
  const base = defaultBarcodePrefs();
  if (!raw) return base;
  try {
    const parsed = JSON.parse(raw) as Partial<BarcodePrefs> & { fields?: Partial<LabelFieldFlags> };
    const size = LABEL_SIZES.some((row) => row.id === parsed.size) ? parsed.size as LabelSizeId : base.size;
    const printer = parsed.printer === "label" ? "label" : "regular";
    return {
      printer,
      size,
      fields: {
        salePrice: parsed.fields?.salePrice === true,
        companyName: parsed.fields?.companyName === true,
        itemName: parsed.fields?.itemName === true,
        discount: parsed.fields?.discount === true,
        serial: parsed.fields?.serial === true,
      },
    };
  } catch {
    return base;
  }
}

export function labelSize(id: string): LabelSize {
  return LABEL_SIZES.find((row) => row.id === id) || LABEL_SIZES[1]!;
}

export type PhysicalLabel = {
  header?: string;
  code: string;
  line1?: string;
  line2?: string;
  line3?: string;
  line4?: string;
  salePrice?: string;
  companyName?: string;
  itemName?: string;
  serial?: string;
};

function esc(value: string): string {
  return value
    .replaceAll("&", "&" + "amp;")
    .replaceAll("<", "&" + "lt;")
    .replaceAll(">", "&" + "gt;")
    .replaceAll('"', "&" + "quot;");
}

function line(value: string | undefined, className: string): string {
  const text = String(value || "").trim();
  if (!text) return "";
  return `<div class="${className}">${esc(text)}</div>`;
}

/** One label. Preview and print both use this markup. Discount is never invented. */
export function labelInnerHtml(label: PhysicalLabel, size: LabelSize): string {
  const barcode = code128Svg(label.code, size.bar * 3);
  return `<div class="sjmr-label" style="width:${size.w}mm;height:${size.h}mm;font-size:${size.font}pt">
    ${line(label.header, "h")}
    <div class="bars">${barcode}</div>
    <div class="code">${esc(label.code)}</div>
    ${line(label.line1, "t")}
    ${line(label.line2, "t")}
    ${line(label.line3, "t")}
    ${line(label.line4, "t")}
    ${line(label.itemName, "t")}
    ${line(label.companyName, "t")}
    ${line(label.salePrice, "t")}
    ${line(label.serial, "t")}
  </div>`;
}

const LABEL_CSS = `
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; color: #000; }
  .sjmr-label {
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    overflow: hidden; text-align: center; font-family: Arial, Helvetica, sans-serif;
    line-height: 1.05; page-break-inside: avoid; background: #fff; color: #000;
  }
  .sjmr-label .bars { width: 92%; }
  .sjmr-label .bars svg { display: block; width: 100%; height: 38%; }
  .sjmr-label .h { font-weight: 700; }
  .sjmr-label .code { font-weight: 700; letter-spacing: 0.03em; }
  .sjmr-label .t { max-width: 96%; overflow: hidden; white-space: nowrap; }
`;

/** Same CSS as the on-screen label. Regular printer is an A4 grid. Label printer is one label per page. */
export function labelDocument(labels: PhysicalLabel[], sizeId: string, printer: LabelPrinter): string {
  const size = labelSize(sizeId);
  const bodies = labels.map((label) => labelInnerHtml(label, size)).join("");
  if (printer === "label") {
    return `<!doctype html><html><head><meta charset="utf-8"><title>Labels</title><style>
      ${LABEL_CSS}
      @page { size: ${size.w}mm ${size.h}mm; margin: 0; }
      .sjmr-label { page-break-after: always; }
    </style></head><body>${bodies}</body></html>`;
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>Labels</title><style>
    ${LABEL_CSS}
    @page { size: A4; margin: 4mm; }
    .sheet {
      display: grid;
      grid-template-columns: repeat(${size.cols}, ${size.w}mm);
      grid-auto-rows: ${size.h}mm;
      justify-content: center;
      align-content: start;
    }
  </style></head><body><div class="sheet">${bodies}</div></body></html>`;
}

/** Hidden iframe. Does not open a browser tab. */
export function printLabelDocument(html: string) {
  if (typeof document === "undefined") return;
  if (isIphone() || typeof (window as unknown as { SjmrAndroid?: { print?: unknown } }).SjmrAndroid?.print === "function") {
    printHtml("Barcode labels", html);
    return;
  }
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) {
    iframe.remove();
    throw new Error("Could not open the label print");
  }
  doc.open();
  doc.write(html);
  doc.close();
  window.setTimeout(() => {
    win.focus();
    win.print();
    window.setTimeout(() => iframe.remove(), 1500);
  }, 50);
}
