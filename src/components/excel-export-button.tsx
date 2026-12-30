import { useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui";
import { useApp } from "@/lib/use-app";
import { askHiSecPin } from "@/lib/hi-sec";
import { exportAllowedForAdmin, type ExportScreen } from "@/lib/module-flags";
import { exportMasterExcel } from "@/lib/server/master-excel";
import { downloadBase64 } from "@/lib/utils";

export function ExcelExportButton({ screen }: { screen: ExportScreen }) {
  const { staff, settings } = useApp();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const superAdmin = staff?.role === "SUPERADMIN";
  const admin = staff?.role === "ADMIN";
  const allowed = superAdmin || (admin && exportAllowedForAdmin(settings?.export_admin_flags, screen));
  if (!allowed) return null;

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        disabled={busy}
        onClick={async () => {
          setErr("");
          setBusy(true);
          try {
            let hiSecPin = "";
            if (!superAdmin) {
              const pin = await askHiSecPin("Enter the Hi-Sec PIN to export this list.");
              if (!pin) return;
              hiSecPin = pin;
            }
            const file = await exportMasterExcel({ data: { screen, hiSecPin } });
            downloadBase64(file.filename, file.base64);
          } catch (e) {
            setErr(e instanceof Error ? e.message : "Export failed");
          } finally {
            setBusy(false);
          }
        }}
      >
        <Download className="h-4 w-4" /> {busy ? "Exporting…" : "Export to Excel"}
      </Button>
      {err ? <span className="self-center text-xs text-danger">{err}</span> : null}
    </>
  );
}
