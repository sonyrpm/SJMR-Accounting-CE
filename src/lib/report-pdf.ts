import { saveReportPdf } from "@/lib/pdf-service";
import { heavyJobBlocked, printSizeVerdict } from "@/lib/resource-guard";

/** Client-only PDF action. Keep the report HTML builders safe for the books-server bundle. */
export function exportReportPdf(title: string, html: string, opts?: { onError?: (message: string) => void }) {
  void (async () => {
    const blocked = printSizeVerdict(html) || await heavyJobBlocked();
    if (blocked) throw new Error(blocked);
    const result = await saveReportPdf({ filename: `${title}.pdf`, html, module: "Report" });
    if (!result.ok) throw new Error(result.error || "Could not save PDF.");
  })().catch(error => opts?.onError?.(error instanceof Error ? error.message : "Could not save PDF."));
}
