import { useState } from "react";
import { SettingRow } from "@/components/setting-row";
import { Button, Select } from "@/components/ui";
import { CPU_LIMIT_CHOICES, DEFAULT_LOAD_LIMITS, MEMORY_LIMIT_CHOICES, pcStorage, readLoadLimits, readMachineLoad, writeLoadLimits, type LoadLimits } from "@/lib/resource-guard";

/** Settings > Display > This computer: above which memory and processor use a report, PDF or Excel file is not started. Saved at once. */
export function LoadLimitCard() {
  const [limits, setLimits] = useState<LoadLimits>(() => readLoadLimits(pcStorage()));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const save = (next: LoadLimits) => {
    setLimits(next);
    setNote(writeLoadLimits(pcStorage(), next) ? "Saved on this computer." : "This computer does not let SJMR keep this choice.");
  };
  async function check() {
    setBusy(true);
    const load = await readMachineLoad();
    setBusy(false);
    const part = (name: string, value?: number) => (Number.isFinite(value) ? `${name} ${Math.round(value as number)}%` : "");
    setNote(load ? `Now: ${[part("memory", load.memoryPct), part("processor", load.cpuPct)].filter(Boolean).join(", ")}.` : "This device cannot be measured, so nothing is ever stopped here.");
  }
  const select = (key: keyof LoadLimits, label: string, choices: number[]) => (
    <Select aria-label={label} className="w-44" value={limits[key]} onChange={(e) => save({ ...limits, [key]: Number(e.target.value) })}>
      {choices.map((n) => (
        <option key={n} value={n}>{n === 0 ? "No limit" : `${n}%${n === DEFAULT_LOAD_LIMITS[key] ? " (standard)" : ""}`}</option>
      ))}
    </Select>
  );
  return (
    <>
      <SettingRow title="Memory limit for reports and PDF" hint="A report, PDF or Excel file is not started while this computer uses more memory than this. With no limit a large report can make a full computer very slow.">
        {select("memory", "Memory limit for reports and PDF", MEMORY_LIMIT_CHOICES)}
      </SettingRow>
      <SettingRow title="Processor limit for reports and PDF" hint={<>The same for a busy processor. <span role="status">{note}</span></>}>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void check()}>{busy ? "Checking…" : "Check now"}</Button>
          {select("cpu", "Processor limit for reports and PDF", CPU_LIMIT_CHOICES)}
        </div>
      </SettingRow>
    </>
  );
}
