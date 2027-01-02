// Fix 928: Settings > Display. One page in place of "My Preferences" and "Display & Devices"; the label on each card says who it is for.
import { useEffect, useState, type ReactNode } from "react";
import { SaveBar, SaveMark, useAutoSave } from "@/components/auto-save";
import { FormLayoutCard } from "@/components/form-layout-card";
import { LoadLimitCard } from "@/components/load-limit-card";
import { NavFontCard } from "@/components/nav-font-card";
import { NumberBox } from "@/components/number-box";
import { ScopeCard } from "@/components/scope-card";
import { Segmented, SettingRow, SwitchControl } from "@/components/setting-row";
import { StartMaximizedSetting } from "@/components/start-maximized-setting";
import { Input } from "@/components/ui";
import type { ChangeOptions } from "@/lib/auto-save";
import { setMyPrefs, useMyPrefs } from "@/lib/my-prefs-store";
import { saveMyPreferences } from "@/lib/server/user-prefs";
import { isElectronUi } from "@/lib/ui-prefs";
import { PERSONAL_KEYS, PREF_ROWS, type PersonalKey, type UserPrefs } from "@/lib/user-prefs";

type Company = Record<string, unknown>;
const KEYS = Object.keys(PERSONAL_KEYS) as PersonalKey[];
/** Every key, null where this user has no own choice. */
const ownValues = (mine: UserPrefs) => Object.fromEntries(KEYS.map((key) => [key, mine[key] ?? null]));

/** The lines for the kind of window you look at; the other kind waits behind one click, so nothing is hidden for good. */
function WindowRows({ row }: { row: (key: PersonalKey, title: string, hint: string) => ReactNode }) {
  const [program, setProgram] = useState(false);
  useEffect(() => setProgram(isElectronUi()), []);
  const lines = (inProgram: boolean) => PREF_ROWS.map((line) => row(inProgram ? line.program : line.browser, line.title, line.hint));
  return (
    <>
      {lines(program)}
      <details className="py-3">
        <summary className="cursor-pointer text-sm font-medium text-primary">The same for {program ? "a browser or phone" : "the SJMR program window"}</summary>
        <div className="divide-y divide-border/60">{lines(!program)}</div>
      </details>
    </>
  );
}

function MyChoice({ company }: { company: Company }) {
  const mine = useMyPrefs();
  const { saver, change, area } = useAutoSave("my-choice", {
    send: async (keys, values) => {
      const patch = Object.fromEntries(keys.map((key) => [key, values[key] ?? null]));
      if ("ui_save_delay_sec" in patch) {
        const text = String(patch.ui_save_delay_sec ?? "").trim(), seconds = Number(text);
        if (text && (!Number.isInteger(seconds) || seconds < 1 || seconds > 60)) throw new Error("the Save button can wait 1 to 60 seconds. Leave the box empty to follow the company.");
        patch.ui_save_delay_sec = text ? seconds : null;
      }
      const answer = await saveMyPreferences({ data: { patch: patch as Partial<Record<PersonalKey, boolean | number | null>> } });
      setMyPrefs(answer.prefs);
      return ownValues(answer.prefs);
    },
  });
  useEffect(() => saver.load(ownValues(mine)), [saver, mine]);
  const row = (key: PersonalKey, title: string) => {
    const own = saver.values[key];
    return (
      <SettingRow key={key} title={title} hint={`Company setting: ${company[key] === true ? "On" : "Off"}`} mark={<SaveMark saver={saver} at={key} />}>
        <div data-pref={key}><Segmented name={title} value={own == null ? "company" : own ? "on" : "off"} options={[{ value: "company", label: "As company" }, { value: "on", label: "On" }, { value: "off", label: "Off" }]}
          onChange={(next) => change({ [key]: next === "company" ? null : next === "on" }, { typing: false })} /></div>
      </SettingRow>
    );
  };
  return (
    <div {...area}>
      <SaveBar saver={saver} />
      <ScopeCard id="display-mine" title="My choice" scope="me" note="Your own choice wins over the company setting, wherever you sign in." data-my-preferences="">
        <WindowRows row={row} />
        <SettingRow title="Save button waits" hint={`Seconds after a save, 1 to 60. Company setting: ${Number(company.ui_save_delay_sec ?? 10)} seconds`} mark={<SaveMark saver={saver} at="ui_save_delay_sec" />}>
          <div className="w-36" data-pref="ui_save_delay_sec"><Input id="personal-save-delay" inputMode="numeric" aria-label="Save button waits, my choice in seconds" placeholder="As company" value={String(saver.values.ui_save_delay_sec ?? "")} onChange={(event) => change({ ui_save_delay_sec: event.target.value })} /></div>
        </SettingRow>
      </ScopeCard>
    </div>
  );
}

export function DisplaySettings({ company, form, set, mark, canView, canSave }: {
  /** the company settings as saved, for "Company setting: Off" */
  company: Company;
  form: Company;
  set: (key: string, value: boolean | number, options?: ChangeOptions) => void;
  mark: (at: string) => ReactNode;
  canView: boolean;
  canSave: boolean;
}) {
  return (
    <>
      <ScopeCard id="display-pc" title="This computer" scope="pc">
        <NavFontCard />
        <StartMaximizedSetting />
        <FormLayoutCard />
        <LoadLimitCard />
      </ScopeCard>
      <MyChoice company={company} />
      {canView ? (
        <ScopeCard id="display-company" title="For everybody" scope="company" note={canSave ? "Used when a person has no own choice." : "Used when a person has no own choice. Only a user who may edit Settings can change it."}>
          <WindowRows row={(key, title, hint) => (
            <SettingRow key={key} title={title} hint={hint} mark={mark(key)}>
              <SwitchControl on={form[key] === true} label={`${title}, whole company`} disabled={!canSave} onChange={(on) => set(key, on)} />
            </SettingRow>
          )} />
          <SettingRow title="Save button waits" hint="Seconds, 1 to 60. After a save the Save button stays off, so a document is not saved twice. After an error it is on again at once." mark={mark("ui_save_delay_sec")}>
            <div className="w-24"><NumberBox label="Save button waits, whole company in seconds" min={1} max={60} disabled={!canSave} value={Number(form.ui_save_delay_sec || 10)} onValue={(n) => set("ui_save_delay_sec", Math.max(1, Math.min(60, Math.round(n))))} /></div>
          </SettingRow>
        </ScopeCard>
      ) : null}
    </>
  );
}
