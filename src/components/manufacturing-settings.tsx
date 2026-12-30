import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Alert, Button, Card } from "@/components/ui";
import { manufacturingOverview, setManufacturingEnabled } from "@/lib/server/manufacturing";
import { useApp } from "@/lib/use-app";
export function ManufacturingSettings() {
  const { staff } = useApp(),
    qc = useQueryClient();
  const manage = ["ADMIN", "SUPERADMIN"].includes(staff?.role || "");
  const q = useQuery({
    queryKey: ["manufacturing", "settings"],
    queryFn: () => manufacturingOverview({ data: { settingsOnly: true } }),
    enabled: manage,
  });
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  if (!manage) return null;
  return (
    <Card className="space-y-3">
      <h3 className="font-semibold">Manufacturing</h3>
      <p className="text-sm text-muted">
        Assembly items, bills of materials and Build/Unbuild under Inventory. Material cost only;
        labour and overhead are not capitalized.
      </p>
      {(error || q.error) && <Alert tone="danger">{error || q.error?.message}</Alert>}
      <Button
        disabled={busy || !q.data}
        variant="secondary"
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            await setManufacturingEnabled({ data: { enabled: !q.data?.enabled } });
            await qc.invalidateQueries({ queryKey: ["manufacturing"] });
          } catch (e) {
            setError(e instanceof Error ? e.message : "Could not update Manufacturing");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Saving…" : q.data?.enabled ? "Disable Manufacturing" : "Enable Manufacturing"}
      </Button>
    </Card>
  );
}
