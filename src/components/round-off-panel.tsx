import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { saveSettings } from "@/lib/server/masters";
import { listAccounts } from "@/lib/server/ledger";
import { useApp } from "@/lib/use-app";
import { SETTINGS_CARD } from "@/lib/unsaved";
import { SaveNote, useAutoSave } from "@/components/auto-save";
import { NumberBox } from "@/components/number-box";
import { Card, Field, Input } from "@/components/ui";
import {
  ROUND_INCREMENTS,
  defaultRoundOffPolicy,
  formatRoundOff,
  beforeRoundCaption,
  normalizeRoundOffPolicy,
  resolveDocumentRoundOff,
  validateRoundOffPolicy,
  type RoundOffPolicy,
  type RoundSideName,
  type RoundSidePolicy,
} from "@/lib/round-off";

const METHOD_LABEL: Record<string, string> = {
  NORMAL: "Normal (nearest)",
  DOWN: "Downward",
  UP: "Upward",
  MANUAL: "Manual",
};

function SideEditor({
  title,
  side,
  onChange,
}: {
  title: string;
  side: RoundSidePolicy;
  onChange: (next: RoundSidePolicy) => void;
}) {
  const toggleMethod = (method: RoundSidePolicy["allowedMethods"][number], on: boolean) => {
    const allowed = on ? [...new Set([...side.allowedMethods, method])] : side.allowedMethods.filter((item) => item !== method);
    onChange({ ...side, allowedMethods: allowed.length ? allowed : side.allowedMethods });
  };
  return (
    <div className="space-y-2 rounded-md border border-border p-3">
      <h3 className="font-medium">{title}</h3>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={side.enabled} onChange={(e) => onChange({ ...side, enabled: e.target.checked })} /> Enable on new documents</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={side.auto} onChange={(e) => onChange({ ...side, auto: e.target.checked })} /> Auto round-off on new documents</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={side.allowDocument} onChange={(e) => onChange({ ...side, allowDocument: e.target.checked })} /> Allow apply or remove on one document</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={side.allowMethodChange} onChange={(e) => onChange({ ...side, allowMethodChange: e.target.checked })} /> Allow method and increment on the document</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={side.allowManual} onChange={(e) => onChange({ ...side, allowManual: e.target.checked })} /> Allow a manual amount</label>
      <Field label="Default method">
        <select className="h-11 w-full rounded-md border border-border bg-surface px-3 text-sm" value={side.method} onChange={(e) => onChange({ ...side, method: e.target.value as RoundSidePolicy["method"] })}>
          {side.allowedMethods.map((method) => <option key={method} value={method}>{METHOD_LABEL[method]}</option>)}
        </select>
      </Field>
      <Field label="Default increment">
        <select className="h-11 w-full rounded-md border border-border bg-surface px-3 text-sm" value={String(side.increment)} onChange={(e) => onChange({ ...side, increment: Number(e.target.value) })}>
          {side.allowedIncrements.map((n) => <option key={n} value={n}>{n.toFixed(2)}</option>)}
        </select>
      </Field>
      <div className="flex flex-wrap gap-3 text-sm">
        {(["NORMAL", "DOWN", "UP", "MANUAL"] as const).map((method) => (
          <label key={method} className="flex items-center gap-1">
            <input type="checkbox" checked={side.allowedMethods.includes(method)} onChange={(e) => toggleMethod(method, e.target.checked)} />
            {METHOD_LABEL[method]}
          </label>
        ))}
      </div>
      <div className="flex flex-wrap gap-3 text-sm">
        {ROUND_INCREMENTS.map((n) => (
          <label key={n} className="flex items-center gap-1">
            <input type="checkbox" checked={side.allowedIncrements.some((item) => Math.abs(item - n) < 0.001)} onChange={(e) => {
              const allowed = e.target.checked ? [...side.allowedIncrements, n] : side.allowedIncrements.filter((item) => Math.abs(item - n) > 0.001);
              onChange({ ...side, allowedIncrements: allowed.length ? allowed : side.allowedIncrements });
            }} />
            {n.toFixed(2)}
          </label>
        ))}
      </div>
    </div>
  );
}

export function DocumentRoundOff({
  side,
  policyText,
  before,
  enabled,
  method,
  increment,
  amount,
  lockedSaved,
  lang,
  onChange,
}: {
  side: RoundSideName;
  policyText: string;
  before: number;
  enabled: boolean;
  method: string;
  increment: number;
  amount: number;
  lockedSaved: boolean;
  /** Invoice language: en, ar, or both. The row uses the same words as the print. */
  lang?: unknown;
  onChange: (next: { enabled: boolean; method: string; increment: number; amount: number; touched: boolean }) => void;
}) {
  const policy = normalizeRoundOffPolicy(policyText);
  const rule = policy[side];
  const available = policy.master && rule.enabled;
  const locked = !available || !rule.allowDocument;
  let previewError = "";
  let shown: number;
  let final: number;
  try {
    const decision = resolveDocumentRoundOff({
      policy,
      side,
      before,
      request: { enabled, method, increment, amount },
      existing: lockedSaved ? { enabled, method, increment, amount, before, final: before + amount, appliedBy: "DOCUMENT_CHOICE" } : null,
    });
    shown = decision.amount;
    final = decision.final;
  } catch (error) {
    previewError = error instanceof Error ? error.message : "Round off is not valid";
    final = before;
    shown = enabled ? amount : 0;
  }
  if (side === "sales" && !available && !enabled && shown === 0 && !previewError) return null;
  const manual = (rule.allowMethodChange ? method : rule.method) === "MANUAL";
  return (
    <div className="space-y-2 border-t border-border pt-2">
      <div className="flex items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-[#6B7280]">
          <input
            type="checkbox"
            checked={enabled}
            disabled={locked}
            onChange={(e) => onChange({ enabled: e.target.checked, method: method || rule.method, increment: increment || rule.increment, amount, touched: true })}
          />
          Apply Round Off
        </label>
        {manual && enabled ? (
          <Input className="h-9 w-32 text-right" type="number" step="0.01" disabled={!available || !rule.allowManual} value={amount} onChange={(e) => onChange({ enabled, method: "MANUAL", increment, amount: Number(e.target.value), touched: true })} />
        ) : (
          <span className="tabular-nums">{formatRoundOff(shown, policy.negativeStyle)}</span>
        )}
      </div>
      {policy.showBefore && (side === "purchases" || shown !== 0) ? (
        <div className="flex justify-between text-[#6B7280]"><span>{beforeRoundCaption(policy, lang)}</span><span className="tabular-nums">{before.toFixed(2)}</span></div>
      ) : null}
      {side === "purchases" && <div className="flex justify-between text-[#6B7280]"><span>Final payable</span><span className="tabular-nums">{final.toFixed(2)}</span></div>}
      <p className="text-[11px] text-[#6B7280]">
        {side === "purchases" ? "Enter the adjustment printed on the supplier invoice. Minus reduces payable; plus increases payable." : `${rule.method === "MANUAL" ? "Manual" : METHOD_LABEL[rule.method] || rule.method} · ${Number(rule.increment || increment || 1).toFixed(2)}`}
      </p>
      {previewError ? <p className="text-[11px] text-danger">{previewError}</p> : null}
      {rule.allowMethodChange && enabled ? (
        <div className="flex gap-2">
          <select className="h-9 rounded-md border border-border bg-surface px-2 text-xs" value={method || rule.method} onChange={(e) => onChange({ enabled, method: e.target.value, increment, amount, touched: true })}>
            {rule.allowedMethods.map((item) => <option key={item} value={item}>{METHOD_LABEL[item]}</option>)}
          </select>
          <select className="h-9 rounded-md border border-border bg-surface px-2 text-xs" value={String(increment || rule.increment)} onChange={(e) => onChange({ enabled, method, increment: Number(e.target.value), amount, touched: true })}>
            {rule.allowedIncrements.map((n) => <option key={n} value={n}>{n.toFixed(2)}</option>)}
          </select>
        </div>
      ) : null}
    </div>
  );
}

export function RoundOffSettingsPanel() {
  const { settings, refresh } = useApp();
  // Fix 927: saves by itself
  const { saver, change, area } = useAutoSave(`${SETTINGS_CARD}round-off`, {
    send: async (_keys, values) => {
      const next = values as unknown as RoundOffPolicy;
      const problem = validateRoundOffPolicy(next);
      if (problem) throw new Error(problem);
      await saveSettings({ data: { round_off_policy: JSON.stringify(next) } });
      await refresh().catch(() => undefined);
    },
  });
  const policy = { ...defaultRoundOffPolicy(), ...saver.values } as RoundOffPolicy;
  const set = (patch: Partial<RoundOffPolicy>) => change(patch);
  // Fix 404: round-off may post to any active income or expense account (default 11046 ROUND OFF).
  const accounts = useQuery({ queryKey: ["accounts", "round-off"], queryFn: () => listAccounts({ data: { q: "" } }) });
  const roundAccounts = ((accounts.data || []) as Array<Record<string, unknown>>)
    .filter((a) => ["EXPENSE", "REVENUE", "INCOME"].includes(String(a.type || "").toUpperCase()) && a.is_active !== false)
    .map((a) => ({ code: String(a.code || ""), name: String(a.name || ""), type: String(a.type || "").toUpperCase() }));
  useEffect(() => {
    if (settings) saver.load({ ...normalizeRoundOffPolicy(settings?.round_off_policy || "") });
  }, [settings, saver]);
  const setSide = (name: RoundSideName, side: RoundSidePolicy) => set({ [name]: side });
  return (
    <Card className="space-y-3" {...area}>
      <div className="flex flex-wrap items-start justify-between gap-x-3"><h2 className="font-semibold">Round Off</h2><SaveNote saver={saver} /></div>
      <p className="text-sm text-muted">Rounds the final amount to pay, after tax. Auto off still allows rounding on one invoice or bill when that option is enabled. A change applies to new invoices and bills only; saved documents keep the round-off they were posted with.</p>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={policy.master} onChange={(e) => set({ master: e.target.checked })} /> Enable round off</label>
      <div className="grid gap-3 lg:grid-cols-2">
        <SideEditor title="Sales invoices" side={policy.sales} onChange={(side) => setSide("sales", side)} />
        <SideEditor title="Purchase bills" side={policy.purchases} onChange={(side) => setSide("purchases", side)} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Maximum manual amount"><NumberBox min={0.01} max={1} step={0.01} value={policy.maxManual} onValue={(n) => set({ maxManual: n })} /></Field>
        <Field label="Maximum automatic amount"><NumberBox min={0.01} max={1} step={0.01} value={policy.maxAuto} onValue={(n) => set({ maxAuto: n })} /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={policy.showRow} onChange={(e) => set({ showRow: e.target.checked })} /> Show the round-off row. A non-zero amount still prints so the total reconciles.</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={policy.showZero} onChange={(e) => set({ showZero: e.target.checked })} /> Show a zero round-off row</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={policy.showBefore} onChange={(e) => set({ showBefore: e.target.checked })} /> Show the "before round off" row on printed invoices (all layouts)</label>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Before round off, English"><Input value={policy.beforeLabel} maxLength={16} onChange={(e) => set({ beforeLabel: e.target.value })} /></Field>
        <Field label="Before round off, Arabic"><Input dir="rtl" value={policy.beforeLabelAr} maxLength={11} onChange={(e) => set({ beforeLabelAr: e.target.value })} /></Field>
      </div>
      <Field label="Negative amount">
        <select className="h-11 w-full rounded-md border border-border bg-surface px-3 text-sm" value={policy.negativeStyle} onChange={(e) => set({ negativeStyle: e.target.value === "parentheses" ? "parentheses" : "minus" })}>
          <option value="minus">Minus</option>
          <option value="parentheses">Parentheses</option>
        </select>
      </Field>
      <Field label="Round-off account">
        <select className="h-11 w-full rounded-md border border-border bg-surface px-3 text-sm" value={policy.accountCode} onChange={(e) => set({ accountCode: e.target.value })}>
          {roundAccounts.some((a) => a.code === policy.accountCode) ? null : <option value={policy.accountCode}>{policy.accountCode}</option>}
          {roundAccounts.map((a) => <option key={a.code} value={a.code}>{a.code} {a.name} ({a.type === "EXPENSE" ? "expense" : "income"})</option>)}
        </select>
      </Field>
      <p className="text-xs text-muted">Default account 11046 ROUND OFF (expense); an income account can be chosen instead. A gain is a credit and a loss a debit on that account. Saved documents keep the account they were posted with. The limit is 1.00. This does not change VAT.</p>
    </Card>
  );
}
