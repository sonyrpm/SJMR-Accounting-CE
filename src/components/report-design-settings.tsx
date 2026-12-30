import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Card, Input, Select } from "@/components/ui";
import { SettingRow, SettingsSection, SwitchControl } from "@/components/setting-row";
import { saveSettings } from "@/lib/server/masters";
import { useApp } from "@/lib/use-app";
import { SaveBar, useAutoSave } from "@/components/auto-save";
import { confirmChoice } from "@/components/confirm-dialog";
import { sameSettingValue } from "@/lib/settings-save";
import { SETTINGS_CARD } from "@/lib/unsaved";
import {
  DEFAULT_FOOTER_TEXT,
  DEFAULT_REPORT_DESIGN,
  DESIGN_PRESETS,
  FONT_CHOICES,
  MAX_SAVED_LOOKS,
  applyOwnLook,
  deleteOwnLook,
  saveOwnLook,
  REPORT_SETS,
  applyDesignPreset,
  copyColumnChoices,
  normalizeReportDesign,
  reportDesignToText,
  resolveColumns,
  sharedColumnCount,
  type ColAlign,
  type ColFmt,
  type ColumnSetting,
  type ReportDesign,
} from "@/lib/report-design";
import { platformArticleHtml } from "@/lib/report-platform";
import { sampleReportDoc } from "@/lib/report-design-sample";
import { activeCurrency } from "@/lib/amount-format";

const ACCENTS = ["#0e7c7b", "#1f4e8c", "#7a2e4f", "#a65a12", "#2f6b2f", "#333333"];

type Edit = (change: (draft: ReportDesign) => void) => void;

/** The settings of one report's columns as a full list (saved choice, else the report's standard columns). */
function columnList(reportKey: string, design: ReportDesign): ColumnSetting[] {
  const set = REPORT_SETS[reportKey];
  if (!set) return [];
  const saved = design.reports[reportKey];
  if (saved) return saved.map((c) => ({ ...c }));
  const shown = set.columns.filter((c) => c.on).map((c) => ({ id: c.id, show: true }));
  const hidden = set.columns.filter((c) => !c.on).map((c) => ({ id: c.id, show: false }));
  return [...shown, ...hidden];
}

/** Settings > Report design: one place for every printed report, PDF, Excel and WhatsApp copy of a company. */
export function ReportDesignSettings() {
  const { settings, can, staff, refresh } = useApp();
  const admin = staff?.role === "ADMIN" || staff?.role === "SUPERADMIN";
  const allowed = admin && can("settings", "edit");
  const saved = useMemo(() => normalizeReportDesign(settings?.report_design), [settings?.report_design]);
  // Fix 927: saves by itself: a click at once, a typed text when its box is left
  const { saver, change, area } = useAutoSave(`${SETTINGS_CARD}report-design`, {
    send: async (_keys, values) => {
      await saveSettings({ data: { report_design: reportDesignToText(values as unknown as ReportDesign) } });
      await refresh().catch(() => undefined);
    },
  });
  const read = Boolean(settings);
  useEffect(() => {
    if (read) saver.load({ ...saved });
  }, [read, saved, saver]);
  const design = useMemo(() => ({ ...saved, ...saver.values }) as ReportDesign, [saved, saver.values]);
  const [reportKey, setReportKey] = useState<string>(Object.keys(REPORT_SETS)[0]!);
  const [copyTo, setCopyTo] = useState<string>("");
  const [copyNote, setCopyNote] = useState("");
  const [lookName, setLookName] = useState("");
  const [err, setErr] = useState("");

  const apply = (next: ReportDesign) => {
    const from = design as unknown as Record<string, unknown>, to = next as unknown as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) if (!sameSettingValue(from[key], to[key])) patch[key] = to[key];
    change(patch, { at: "design" });
  };
  const edit: Edit = (fn) => {
    const next = JSON.parse(JSON.stringify(design)) as ReportDesign;
    fn(next);
    apply(next);
  };
  const cols = columnList(reportKey, design);
  const setCols = (next: ColumnSetting[]) => edit((d) => { d.reports[reportKey] = next; });
  const patchCol = (id: string, patch: Partial<ColumnSetting>) => setCols(cols.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  const moveCol = (id: string, step: -1 | 1) => {
    const i = cols.findIndex((c) => c.id === id);
    const j = i + step;
    if (i < 0 || j < 0 || j >= cols.length) return;
    const next = [...cols];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setCols(next);
  };

  const targets = Object.keys(REPORT_SETS).filter((k) => sharedColumnCount(reportKey, k) > 0);
  const copyColumns = () => {
    const keys = copyTo === "__all" ? targets : copyTo ? [copyTo] : [];
    if (!keys.length) return;
    const result = copyColumnChoices(design, reportKey, keys);
    const done = Object.keys(result.copied);
    edit((d) => { d.reports = result.design.reports; });
    setCopyNote(done.length ? `Columns of this report copied to ${done.length} report${done.length === 1 ? "" : "s"}: ${done.map((k) => REPORT_SETS[k]!.label).join(", ")}.` : "Nothing to copy: the reports share no column.");
  };

  const preview = useMemo(() => {
    const company = {
      company_name: String(settings?.company_name || ""),
      address: String(settings?.address || ""),
      phone: String(settings?.phone || ""),
      vat_trn: String(settings?.vat_trn || ""),
      logo_url: settings?.logo_url ?? null,
    };
    const doc = sampleReportDoc(reportKey, design, company, activeCurrency());
    doc.printedBy = staff?.name || "Admin";
    return platformArticleHtml(doc, design, { inlineCss: true });
  }, [design, reportKey, settings, staff?.name]);

  const toStandard = async () => {
    if (await confirmChoice("Put the design of all reports back to the standard one? Your own saved looks stay.", { title: "Standard design", confirmLabel: "Use the standard design", cancelLabel: "Cancel" }))
      apply({ ...(JSON.parse(JSON.stringify(DEFAULT_REPORT_DESIGN)) as ReportDesign), ...(design.saved?.length ? { saved: design.saved } : {}) });
  };
  const set = <K extends keyof ReportDesign>(group: K, key: keyof ReportDesign[K], value: unknown) =>
    edit((d) => { (d[group] as Record<string, unknown>)[key as string] = value; });
  const sw = (group: "header" | "excel", key: string, label: string, hint?: string) => (
    <SettingRow title={label} hint={hint}>
      <SwitchControl on={Boolean((design[group] as Record<string, unknown>)[key])} disabled={!allowed} label={label} onChange={(on) => set(group, key as never, on)} />
    </SettingRow>
  );
  const choice = (title: string, hint: string | undefined, value: string | number, options: Array<[string | number, string]>, onChange: (v: string) => void) => (
    <SettingRow title={title} hint={hint}>
      <Select aria-label={title} className="min-w-[170px]" disabled={!allowed} value={String(value)} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => <option key={String(v)} value={String(v)}>{l}</option>)}
      </Select>
    </SettingRow>
  );

  return (
    <div className="space-y-4" data-report-design {...area}>
      {!allowed ? <Alert tone="warn">Only an administrator can change the report design. You can look at the settings here.</Alert> : null}
      <div className="no-print flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-surface px-4 py-2">
        <p className="text-sm text-muted">One design for every report of this company. New prints, PDFs and Excel files use it.</p>
        <Button type="button" variant="secondary" disabled={!allowed} onClick={() => void toStandard()}>Standard design</Button>
        <SaveBar saver={saver} note />
      </div>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
        <div className="space-y-4">
          <Card className="space-y-2" data-design-presets>
            <h3 className="text-sm font-semibold">Ready-made looks</h3>
            <p className="text-xs text-muted">Changes the colour, font, row style and header switches only. Page, numbers, footer text and your columns stay. </p>
            <div className="flex flex-wrap gap-2">
              {DESIGN_PRESETS.map((p) => (
                <button key={p.id} type="button" disabled={!allowed} title={p.note} data-preset={p.id} onClick={() => edit((d) => { Object.assign(d, applyDesignPreset(d, p.id)); })} className="rounded-lg border border-border bg-surface px-3 py-1.5 text-left text-sm hover:bg-black/5 disabled:opacity-50">
                  <span className="mr-2 inline-block h-3 w-3 rounded-full align-middle" style={{ background: p.look.accent }} />{p.label}
                  <span className="block text-[11px] text-muted">{p.note}</span>
                </button>
              ))}
            </div>
            <div className="space-y-2 border-t border-border pt-2" data-own-looks>
              <p className="text-xs text-muted">Your own looks: save the colour, font, row style and switches as they are now, and bring them back with one click. Up to {MAX_SAVED_LOOKS}.</p>
              <div className="flex flex-wrap gap-2">
                {(design.saved ?? []).map((l) => (
                  <span key={l.id} className="inline-flex items-center overflow-hidden rounded-lg border border-border bg-surface text-sm">
                    <button type="button" disabled={!allowed} data-own-look={l.id} className="px-3 py-1.5 hover:bg-black/5 disabled:opacity-50" onClick={() => edit((d) => { Object.assign(d, applyOwnLook(d, l.id)); })}>
                      <span className="mr-2 inline-block h-3 w-3 rounded-full align-middle" style={{ background: l.look.accent }} />{l.name}
                    </button>
                    <button type="button" aria-label={`Delete look ${l.name}`} disabled={!allowed} className="border-l border-border px-2 py-1.5 text-muted hover:bg-black/5 disabled:opacity-50" onClick={() => edit((d) => { Object.assign(d, deleteOwnLook(d, l.id)); })}>×</button>
                  </span>
                ))}
                {!(design.saved ?? []).length ? <span className="text-xs text-muted">None saved yet.</span> : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Input aria-label="Name for this look" className="w-48" maxLength={30} disabled={!allowed} value={lookName} placeholder="Name, for example Branch copy" onChange={(e) => setLookName(e.target.value)} />
                <Button type="button" variant="secondary" disabled={!allowed || !lookName.trim()} onClick={() => { const next = saveOwnLook(design, lookName); if (!next) { setErr(`You can keep ${MAX_SAVED_LOOKS} looks. Delete one first.`); return; } setErr(""); edit((d) => { Object.assign(d, next); }); setLookName(""); }}>Save this look</Button>
              </div>
            </div>
          </Card>
          <Card className="p-0">
            <SettingsSection title="Page and look" note="All reports">
              {choice("Paper", undefined, design.page.paper, [["A4", "A4"], ["Letter", "Letter"]], (v) => set("page", "paper", v))}
              {choice("Orientation", "Auto = a wide table prints on a landscape page.", design.page.orientation, [["auto", "Auto"], ["portrait", "Portrait"], ["landscape", "Landscape"]], (v) => set("page", "orientation", v))}
              <SettingRow title="Margins (mm)" hint="Top, left and right, bottom.">
                <div className="flex gap-1.5">
                  {(["marginTopMm", "marginSideMm", "marginBottomMm"] as const).map((k) => (
                    <Input key={k} aria-label={k} type="number" min={6} max={30} className="w-16" disabled={!allowed} value={design.page[k]} onChange={(e) => set("page", k, Number(e.target.value))} />
                  ))}
                </div>
              </SettingRow>
              <SettingRow title="Accent colour" hint="Heading bar, table heading and tiles.">
                <div className="flex flex-wrap items-center gap-1.5">
                  {ACCENTS.map((c) => (
                    <button key={c} type="button" aria-label={`Accent ${c}`} disabled={!allowed} onClick={() => set("look", "accent", c)} className="h-6 w-6 rounded-full border-2" style={{ background: c, borderColor: design.look.accent === c ? "#0c1f2e" : "#fff", boxShadow: "0 0 0 1px #c5d2db" }} />
                  ))}
                  <Input aria-label="Accent colour code" className="w-24" disabled={!allowed} value={design.look.accent} onChange={(e) => set("look", "accent", e.target.value)} />
                </div>
              </SettingRow>
              {choice("Font", "A font not on the PC falls back to Noto Sans.", design.look.font, FONT_CHOICES.map((f) => [f.id, f.label]), (v) => set("look", "font", v))}
              <SettingRow title="Text size (pt)">
                <Input aria-label="Text size" type="number" step="0.5" min={7.5} max={12} className="w-20" disabled={!allowed} value={design.look.sizePt} onChange={(e) => set("look", "sizePt", Number(e.target.value))} />
              </SettingRow>
              {choice("Row style", undefined, design.look.rows, [["striped", "Striped"], ["lined", "Lines"], ["plain", "Plain"]], (v) => set("look", "rows", v))}
              {choice("Row height", undefined, design.look.density, [["compact", "Compact"], ["normal", "Normal"], ["roomy", "Roomy"]], (v) => set("look", "density", v))}
            </SettingsSection>
          </Card>
          <Card className="p-0">
            <SettingsSection title="Header and footer">
              {sw("header", "logo", "Logo")}
              {sw("header", "company", "Company name and address")}
              {sw("header", "taxId", "Tax number line")}
              {sw("header", "printedOn", "Printed date")}
              {sw("header", "printedBy", "Printed by (user name)", "The signed-in user who printed or saved the report.")}
              {sw("header", "chips", "Filter tags", "Customer, status, sort and similar choices under the title.")}
              {sw("header", "tiles", "Summary tiles", "Key figures above the table, where the report has them.")}
              <SettingRow title="Footer text" hint="Words: {company} {report} {period} {user} {date}" wide>
                <Input aria-label="Footer text" disabled={!allowed} value={design.footer.text} placeholder={DEFAULT_FOOTER_TEXT} onChange={(e) => set("footer", "text", e.target.value)} />
              </SettingRow>
              {choice("Page numbers", undefined, design.footer.pages, [["x-of-y", "Page 1 of 3"], ["x", "Page 1"], ["none", "None"]], (v) => set("footer", "pages", v))}
            </SettingsSection>
          </Card>
          <Card className="p-0">
            <SettingsSection title="Numbers and dates">
              {choice("Decimals", "Auto = the decimals of the company's currency.", design.numbers.decimals, [["auto", "Company default"], [0, "0"], [1, "1"], [2, "2"], [3, "3"]], (v) => set("numbers", "decimals", v === "auto" ? "auto" : Number(v)))}
              {choice("Thousands", undefined, design.numbers.style, [["comma", "1,234,567.00"], ["space", "1 234 567.00"], ["plain", "1234567.00"], ["eu", "1.234.567,00"]], (v) => set("numbers", "style", v))}
              {choice("Negative figures", undefined, design.numbers.negative, [["minus", "-1,000.00"], ["brackets", "(1,000.00)"]], (v) => set("numbers", "negative", v))}
              {choice("Zero shown as", undefined, design.numbers.zero, [["zero", "0.00"], ["blank", "Blank"], ["dash", "Dash"]], (v) => set("numbers", "zero", v))}
              {choice("Currency mark", "Follows the currency choice in Company profile when set to company.", design.numbers.mark, [["company", "As the company chose"], ["all", "Every row"], ["totals", "Totals only"], ["none", "None"]], (v) => set("numbers", "mark", v))}
              {choice("Date format", undefined, design.numbers.date, [["dmy", "18/11/2026"], ["dmy-short", "18 Nov 2026"], ["ymd", "2026-11-18"], ["mdy", "11/18/2026"]], (v) => set("numbers", "date", v))}
            </SettingsSection>
          </Card>
          <Card className="p-0">
            <SettingsSection title="Excel files">
              {sw("excel", "title", "Title block", "Company, report, period and who printed it, above the table.")}
              {sw("excel", "header", "Coloured heading row")}
              {sw("excel", "freeze", "Keep the heading row in view")}
              {sw("excel", "widths", "Column widths")}
              {sw("excel", "formats", "Number and date formats")}
              {sw("excel", "totals", "Bold total rows")}
              {sw("excel", "filter", "Filter buttons on the heading row")}
            </SettingsSection>
          </Card>
        </div>
        <div className="space-y-4">
          <Card className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Columns of one report</h3>
              <Select aria-label="Report" className="min-w-[230px]" value={reportKey} onChange={(e) => setReportKey(e.target.value)}>
                {Object.entries(REPORT_SETS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
              </Select>
            </div>
            <p className="text-xs text-muted">
              Show or hide a column, change its order, its heading, width, alignment and format. Used by print, PDF, WhatsApp and Excel.
              A choice made with the Columns button on the statement screen of one PC wins on that PC.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full text-[13px]" data-report-columns>
                <thead className="text-left text-xs text-muted">
                  <tr><th className="py-1 pr-2">Show</th><th className="pr-2">Column</th><th className="pr-2">Heading</th><th className="pr-2">Width %</th><th className="pr-2">Align</th><th className="pr-2">Format</th><th>Move</th></tr>
                </thead>
                <tbody>
                  {cols.map((c, i) => {
                    const def = REPORT_SETS[reportKey]!.columns.find((x) => x.id === c.id)!;
                    return (
                      <tr key={c.id} className="border-t border-border/60">
                        <td className="py-1 pr-2"><input type="checkbox" aria-label={`Show ${def.label}`} disabled={!allowed} checked={c.show} onChange={(e) => patchCol(c.id, { show: e.target.checked })} /></td>
                        <td className="pr-2">{def.label}</td>
                        <td className="pr-2"><Input aria-label={`Heading of ${def.label}`} className="h-8 min-w-[110px]" disabled={!allowed} value={c.label ?? def.label} onChange={(e) => patchCol(c.id, { label: e.target.value })} /></td>
                        <td className="pr-2"><Input aria-label={`Width of ${def.label}`} type="number" min={4} max={60} className="h-8 w-16" disabled={!allowed} value={c.width ?? ""} placeholder="auto" onChange={(e) => patchCol(c.id, { width: e.target.value === "" ? undefined : Number(e.target.value) })} /></td>
                        <td className="pr-2">
                          <Select aria-label={`Alignment of ${def.label}`} className="h-8" disabled={!allowed} value={c.align ?? "auto"} onChange={(e) => patchCol(c.id, { align: e.target.value as ColAlign })}>
                            <option value="auto">Auto</option><option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option>
                          </Select>
                        </td>
                        <td className="pr-2">
                          <Select aria-label={`Format of ${def.label}`} className="h-8" disabled={!allowed} value={c.fmt ?? "auto"} onChange={(e) => patchCol(c.id, { fmt: e.target.value as ColFmt })}>
                            <option value="auto">Auto</option><option value="money">Amount with mark</option><option value="number">Number</option><option value="int">Whole number</option><option value="date">Date</option><option value="text">Text</option>
                          </Select>
                        </td>
                        <td className="whitespace-nowrap">
                          <button type="button" className="rounded px-1.5 text-muted hover:bg-black/5 disabled:opacity-30" disabled={!allowed || i === 0} aria-label={`Move ${def.label} up`} onClick={() => moveCol(c.id, -1)}>↑</button>
                          <button type="button" className="rounded px-1.5 text-muted hover:bg-black/5 disabled:opacity-30" disabled={!allowed || i === cols.length - 1} aria-label={`Move ${def.label} down`} onClick={() => moveCol(c.id, 1)}>↓</button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {design.reports[reportKey] ? (
              <button type="button" className="text-sm text-primary" disabled={!allowed} onClick={() => edit((d) => { delete d.reports[reportKey]; })}>Use the standard columns of this report</button>
            ) : <p className="text-xs text-muted">This report uses its standard columns.</p>}
            <p className="text-xs text-muted">Printed now: {resolveColumns(reportKey, design).map((c) => c.label).join(" · ") || "none"}</p>
            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2" data-copy-columns>
              <span className="text-sm">Copy these columns to</span>
              <Select aria-label="Copy columns to" className="min-w-[210px]" disabled={!allowed || !targets.length} value={copyTo} onChange={(e) => { setCopyTo(e.target.value); setCopyNote(""); }}>
                <option value="">{targets.length ? "Choose a report" : "No report shares a column"}</option>
                {targets.length > 1 ? <option value="__all">All {targets.length} reports with matching columns</option> : null}
                {targets.map((k) => <option key={k} value={k}>{REPORT_SETS[k]!.label} ({sharedColumnCount(reportKey, k)} matching)</option>)}
              </Select>
              <Button type="button" variant="secondary" disabled={!allowed || !copyTo} onClick={copyColumns}>Copy</Button>
            </div>
            {copyNote ? <p className="text-xs text-muted" role="status">{copyNote}</p> : null}
          </Card>
          <Card className="space-y-2">
            <h3 className="text-sm font-semibold">Live preview</h3>
            <p className="text-xs text-muted">Example data. It changes as you click; the real report uses the same design.</p>
            <div className="overflow-x-auto rounded-md border border-border bg-white p-3 text-[#1c2430]" data-report-preview dangerouslySetInnerHTML={{ __html: preview }} />
          </Card>
        </div>
      </div>
    </div>
  );
}
