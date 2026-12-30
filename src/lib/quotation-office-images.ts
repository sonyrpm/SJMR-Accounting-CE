import type { QuotationExportModel } from "./quotation-export-model.ts";

/** Embedded company marks only; Office export never fetches a remote image. */
export function quotationOfficeImages(model: QuotationExportModel): { data: Uint8Array; type: "png" | "jpg"; width: number; height: number }[] {
  if (!model.details.pdfOptions?.officeImages || !model.signature.company) return [];
  return [model.signature.image, model.signature.stamp].filter(Boolean).map(src => {
    const match = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/i.exec(src);
    const fail = () => new Error("Use a PNG/JPEG company signature and stamp below 1.5 MB, or turn off Office signature/stamp images.");
    if (!match || match[2].length > 2_000_000) throw fail();
    let data: Uint8Array;
    try { data = Uint8Array.from(atob(match[2].replace(/\s/g, "")), c => c.charCodeAt(0)); } catch { throw fail(); }
    const view = new DataView(data.buffer), type = match[1].toLowerCase() === "png" ? "png" : "jpg";
    let width = 0, height = 0;
    if (type === "png" && data.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && view.getUint32(12) === 0x49484452) {
      width = view.getUint32(16); height = view.getUint32(20);
    } else if (type === "jpg" && data[0] === 255 && data[1] === 216) {
      for (let i = 2; i + 8 < data.length;) {
        if (data[i++] !== 255) break;
        while (data[i] === 255) i++;
        const marker = data[i++];
        if (marker === 217 || marker === 218 || i + 2 > data.length) break;
        if (marker === 216 || marker === 1 || marker >= 208 && marker <= 215) continue;
        const length = view.getUint16(i);
        if (length < 2 || i + length > data.length) break;
        if ([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker) && length >= 7) { height = view.getUint16(i + 3); width = view.getUint16(i + 5); break; }
        i += length;
      }
    }
    if (!width || !height || Math.max(width, height) > 6000) throw fail();
    const scale = Math.min(120 / width, 64 / height, 1);
    return { data, type, width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  });
}
