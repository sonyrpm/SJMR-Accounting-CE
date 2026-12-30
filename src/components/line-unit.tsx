import { unitChoices, type ItemUnitChoice } from "@/lib/item-units";

export function LineUnitSelect({
  item,
  value,
  onPick,
}: {
  item?: ItemUnitChoice | null;
  value: string;
  onPick: (unit: string, factor: number) => void;
}) {
  const choices = unitChoices(item);
  if (choices.length < 2) {
    const label = choices[0]?.code || value || "";
    return <input readOnly aria-label="Unit" tabIndex={-1} className="h-8 w-full rounded border border-border bg-slate-50 px-1 text-center text-xs" value={label} />;
  }
  const current = choices.some((row) => row.code === value) ? value : choices[0].code;
  return (
    <select
      aria-label="Unit"
      className="h-8 w-full rounded border border-border bg-white px-1 text-xs"
      data-line-field="unit"
      value={current}
      onChange={(event) => {
        const hit = choices.find((row) => row.code === event.target.value);
        if (hit) onPick(hit.code, hit.factor);
      }}
    >
      {choices.map((row) => (
        <option key={row.code} value={row.code}>{row.code}</option>
      ))}
    </select>
  );
}
