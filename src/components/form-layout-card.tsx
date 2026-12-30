import { useState } from "react";
import { SettingRow, SwitchControl } from "@/components/setting-row";
import { FORM_LAYOUT_EVENT, browserStore, readFormClassic, writeFormClassic } from "@/lib/form-layout";

/** Settings > Display: the classic (old, crowded) sales and purchase form layout. This PC only. Applies at once. */
export function FormLayoutCard() {
  const [classic, setClassic] = useState(() => readFormClassic(browserStore()));
  return (
    <SettingRow title="Classic invoice, quotation and bill form" hint="All fields visible at once. Off: the calmer form with More details and a Details link on each line.">
      <SwitchControl on={classic} label="Classic invoice, quotation and bill form" onChange={(next) => {
        setClassic(next);
        writeFormClassic(browserStore(), next);
        window.dispatchEvent(new Event(FORM_LAYOUT_EVENT));
      }} />
    </SettingRow>
  );
}
