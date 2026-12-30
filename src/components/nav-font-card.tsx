import { useState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { SettingRow } from "@/components/setting-row";
import { applyNavFont, applyNavWidth, clampNavPt, clampNavWidth, DEFAULT_NAV_WIDTH, NAV_CHANGE_EVENT, NAV_WIDTH_LIMITS, readNavWidth, writeNavWidth, DEFAULT_NAV_FONT, NAV_FONT_LIMITS, readNavFont, writeNavFont, type NavFont, applyNavRow, clampNavRow, DEFAULT_NAV_ROW, NAV_ROW_LIMITS, readNavRow, writeNavRow } from "@/lib/nav-font";

/** Settings > Display: the two side menu text sizes, in pt, for this PC only. Applies at once. */
export function NavFontCard() {
  const [open, setOpen] = useState(false);
  const [font, setFont] = useState<NavFont>(() => (typeof window === "undefined" ? { ...DEFAULT_NAV_FONT } : readNavFont(window.localStorage)));

  const save = (next: NavFont) => {
    setFont(next);
    if (typeof window === "undefined") return;
    writeNavFont(window.localStorage, next);
    applyNavFont(next, document.documentElement);
    window.dispatchEvent(new Event(NAV_CHANGE_EVENT));
  };

  const [width, setWidth] = useState<number>(() => (typeof window === "undefined" ? DEFAULT_NAV_WIDTH : readNavWidth(window.localStorage)));
  const saveWidth = (next: number) => {
    setWidth(next);
    if (typeof window === "undefined") return;
    writeNavWidth(window.localStorage, next);
    applyNavWidth(next, document.documentElement);
    window.dispatchEvent(new Event(NAV_CHANGE_EVENT));
  };

  const [row, setRow] = useState<number>(() => (typeof window === "undefined" ? DEFAULT_NAV_ROW : readNavRow(window.localStorage)));
  const saveRow = (next: number) => {
    setRow(next);
    if (typeof window === "undefined") return;
    writeNavRow(window.localStorage, next);
    applyNavRow(next, document.documentElement);
    window.dispatchEvent(new Event(NAV_CHANGE_EVENT));
  };

  const field = (kind: keyof NavFont, label: string, hint: string) => (
    <Field label={`${label} (pt)`}>
      <Input
        type="number"
        step={0.25}
        min={NAV_FONT_LIMITS[kind].min}
        max={NAV_FONT_LIMITS[kind].max}
        value={font[kind]}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === "") return;
          save({ ...font, [kind]: Math.min(NAV_FONT_LIMITS[kind].max, Math.max(NAV_FONT_LIMITS[kind].min, Number(raw) || DEFAULT_NAV_FONT[kind])) });
        }}
        onBlur={() => save({ ...font, [kind]: clampNavPt(kind, font[kind]) })}
      />
      <span className="block text-xs text-muted">{hint}</span>
    </Field>
  );

  return (
    <div>
      <SettingRow title="Side menu" hint="Text size, width and line height. It changes at once; sizes outside the safe range are corrected.">
        <Button type="button" variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Close sizes" : "Change sizes"}</Button>
      </SettingRow>
      {open ? <div className="space-y-3 pb-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {field("item", "Menu items and pinned row", `${NAV_FONT_LIMITS.item.min} to ${NAV_FONT_LIMITS.item.max} pt. Standard ${DEFAULT_NAV_FONT.item} pt.`)}
        {field("group", "Group titles", `${NAV_FONT_LIMITS.group.min} to ${NAV_FONT_LIMITS.group.max} pt. Standard ${DEFAULT_NAV_FONT.group} pt.`)}
      </div>
      <Field label="Side menu width (px)">
        <Input
          type="number"
          step={4}
          min={NAV_WIDTH_LIMITS.min}
          max={NAV_WIDTH_LIMITS.max}
          value={width}
          onChange={(e) => {
            if (e.target.value === "") return;
            saveWidth(Math.min(NAV_WIDTH_LIMITS.max, Math.max(NAV_WIDTH_LIMITS.min, Number(e.target.value) || DEFAULT_NAV_WIDTH)));
          }}
          onBlur={() => saveWidth(clampNavWidth(width))}
        />
        <span className="block text-xs text-muted">{NAV_WIDTH_LIMITS.min} to {NAV_WIDTH_LIMITS.max} px. Standard {DEFAULT_NAV_WIDTH} px. Fixed: the menu keeps this width when a group opens. Pinned names shrink to fit two per row.</span>
      </Field>
      <Field label="Menu line height (px above and below each line)">
        <Input
          type="number"
          step={1}
          min={NAV_ROW_LIMITS.min}
          max={NAV_ROW_LIMITS.max}
          value={row}
          onChange={(e) => {
            if (e.target.value === "") return;
            saveRow(Math.min(NAV_ROW_LIMITS.max, Math.max(NAV_ROW_LIMITS.min, Number(e.target.value) || DEFAULT_NAV_ROW)));
          }}
          onBlur={() => saveRow(clampNavRow(row))}
        />
        <span className="block text-xs text-muted">{NAV_ROW_LIMITS.min} to {NAV_ROW_LIMITS.max} px. Standard {DEFAULT_NAV_ROW} px. A smaller number makes the lines shorter, so more of the menu fits without scrolling.</span>
      </Field>
      <Button type="button" variant="secondary" onClick={() => { save({ ...DEFAULT_NAV_FONT }); saveWidth(DEFAULT_NAV_WIDTH); saveRow(DEFAULT_NAV_ROW); }}>Back to standard sizes</Button>
      </div> : null}
    </div>
  );
}
