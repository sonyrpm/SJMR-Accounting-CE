// What the Template Printer remembers between runs (never the picture): sizes, paper, options.
export type TemplateSaved = {
  dpi: number;
  width: number;
  height: number;
  copies: number;
  printer: string;
  paper: string;
  landscape: boolean;
  pageW: number;
  pageH: number;
  margin: number;
  gap: number;
  border: boolean;
  borderMm: number;
  hLines: boolean;
  vLines: boolean;
  offsetX: number;
  offsetY: number;
};
export const TEMPLATE_DEFAULTS: TemplateSaved = {
  dpi: 300,
  width: 201.9,
  height: 100.9,
  copies: 2,
  printer: "",
  paper: "A4",
  landscape: false,
  pageW: 210,
  pageH: 297,
  margin: 4,
  gap: 10,
  border: false,
  borderMm: 0.05,
  hLines: false,
  vLines: false,
  offsetX: 0,
  offsetY: 0,
};

/** Keeps only known fields with sensible types and ranges; anything else falls back to the default. */
export function checkTemplateSettings(input: unknown): TemplateSaved {
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out: TemplateSaved = { ...TEMPLATE_DEFAULTS };
  const number = (key: "dpi" | "width" | "height" | "copies" | "pageW" | "pageH" | "margin" | "gap" | "borderMm" | "offsetX" | "offsetY", low: number, high: number) => {
    const v = Number(source[key]);
    if (source[key] !== "" && source[key] !== null && Number.isFinite(v) && v >= low && v <= high) out[key] = v;
  };
  number("dpi", 1, 100000);
  number("width", 0.01, 5000);
  number("height", 0.01, 5000);
  number("copies", 1, 1000);
  out.copies = Math.trunc(out.copies);
  number("pageW", 1, 5000);
  number("pageH", 1, 5000);
  number("margin", 0, 5000);
  number("gap", 0, 5000);
  number("borderMm", 0.01, 2);
  number("offsetX", -1000, 1000);
  number("offsetY", -1000, 1000);
  for (const key of ["landscape", "border", "hLines", "vLines"] as const) if (typeof source[key] === "boolean") out[key] = source[key] as boolean;
  for (const key of ["printer", "paper"] as const) if (typeof source[key] === "string" && (source[key] as string).length <= 200) out[key] = source[key] as string;
  return out;
}
