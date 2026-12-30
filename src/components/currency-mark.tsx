import { parseMark } from "@/lib/currency-mark";

/** The currency mark in front of an amount: an image, a text symbol or nothing. `scale` changes only the mark. 1 matches the amount text. */
export function CurrencyMark({ mark, imageClass, textClass, scale = 1 }: { mark: string; imageClass: string; textClass: string; scale?: number }) {
  const parsed = parseMark(mark);
  if (parsed.kind === "image") {
    return <img src={parsed.src} alt="" className={imageClass} style={{ ["--mark-scale" as string]: String(scale) }} />;
  }
  if (parsed.kind === "text") {
    return <span className={textClass} style={{ fontSize: `${scale}em` }}>{parsed.text}</span>;
  }
  return null;
}
