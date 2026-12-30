import { useEffect, useState } from "react";
import { SettingRow, SwitchControl } from "@/components/setting-row";

type StartupPreference = {
  read: () => Promise<boolean>;
  save: (enabled: boolean) => Promise<boolean>;
};

export function StartMaximizedSetting() {
  const [preference, setPreference] = useState<StartupPreference>();
  const [enabled, setEnabled] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const bridge = (window as Window & { sjmrOffice?: { startMaximized?: StartupPreference } }).sjmrOffice?.startMaximized;
    if (!bridge) return;
    let live = true;
    setPreference(bridge);
    void bridge.read().then((value) => {
      if (live) setEnabled(value);
    }).catch(() => {
      if (live) setError("Could not read the startup window setting.");
    });
    return () => { live = false; };
  }, []);

  if (!preference) return null;

  const save = async (next: boolean) => {
    setSaving(true);
    setError("");
    setMessage("");
    try {
      setEnabled(await preference.save(next));
      setMessage("Saved for the next start.");
    } catch {
      setError("Could not save the startup window setting. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingRow title="Start with a full window" hint="The next time SJMR starts on this PC." mark={
      error ? <span role="alert" className="text-xs font-semibold text-danger">{error}</span> : message ? <span role="status" className="text-xs font-semibold text-success">{message}</span> : null}>
      <SwitchControl on={enabled !== false} label="Start with a full window" disabled={enabled === undefined || saving} onChange={(on) => void save(on)} />
    </SettingRow>
  );
}
