import { toSheet } from "./print-doc.ts";
import { quotationExportModel } from "./quotation-export-model.ts";
import { quotationFilename } from "./quotation.ts";
import { heavyJobBlocked } from "./resource-guard.ts";

export async function deliverQuotationFile(bytes: Uint8Array, mime: string, name: string): Promise<void> {
  if (bytes[0] !== 80 || bytes[1] !== 75) throw new Error("The quotation document could not be generated. Please retry.");
  const android = (window as unknown as { SjmrAndroid?: { saveFile?: (data: string, mime: string, name: string) => Promise<{ ok?: boolean; error?: string } | undefined> } }).SjmrAndroid;
  if (android) {
    if (!android.saveFile) throw new Error("Update the Android app or use a browser to save Word and Excel files.");
    if (bytes.length > 24 * 1024 * 1024) throw new Error("This file exceeds the Android 24 MB limit. Use the desktop app.");
    let binary = "";
    for (let start = 0; start < bytes.length; start += 8192) binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
    const result = await android.saveFile(btoa(binary), mime, name);
    if (!result?.ok) throw new Error(result?.error || "File save was not completed. Update the Android app or use a browser.");
    return;
  }
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
  const link = document.createElement("a");
  link.href = url; link.download = name; link.rel = "noopener";
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export async function exportQuotation(id: string, format: "xlsx" | "docx", allowIncomplete = false): Promise<void> {
  if (!id) throw new Error("Save quotation before export");
  const busy = await heavyJobBlocked();
  if (busy) throw new Error(busy);
  const { getPrintDoc } = await import("@/lib/server/sales");
  const saved = await getPrintDoc({ data: { kind: "quotation", id, draft: allowIncomplete } });
  const model = quotationExportModel(saved.settings, toSheet("quotation", saved.doc));
  const bytes = format === "xlsx" ? await (await import("./quotation-export-xlsx.ts")).quotationXlsx(model) : await (await import("./quotation-export-docx.ts")).quotationDocx(model);
  const mime = format === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  await deliverQuotationFile(bytes, mime, quotationFilename(model.no, model.customer.name, format));
}
