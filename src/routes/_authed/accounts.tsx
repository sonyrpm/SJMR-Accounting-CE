import { ExcelExportButton } from "@/components/excel-export-button";
import { rowDeleteAllowed } from "@/lib/delete-visibility";
import { RowMenu } from "@/components/row-menu";
import { openAppPath } from "@/lib/doc-window";
import { Alert, Button, Card, Field, Input, Select } from "@/components/ui";
import { docWindowKey, reportDrillPath } from "@/lib/doc-ref";
import { confirmHiSecDelete } from "@/lib/hi-sec";
import { deleteAccount, listAccounts, saveAccount } from "@/lib/server/ledger";
import { listChequeTemplates } from "@/lib/server/cheque-print";
import { balanceSide, CHART_TREE, leafGroups, reportGroupFor, type ChartNode } from "@/lib/chart-setup";
import { groupFitsType, resolvePlacement } from "@/lib/report-class";
import { useApp } from "@/lib/use-app";
import { formatCurrency } from "@/lib/utils";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useMemo, useState } from "react";

export const Route = createFileRoute("/_authed/accounts")({ component: Page });

function Page() {
  const { can, settings } = useApp();
  const list = useQuery({ queryKey: ["coa"], queryFn: () => listAccounts({ data: { q: "" } }) });
  const chequeTpl = useQuery({ queryKey: ["cheque-templates"], queryFn: () => listChequeTemplates() });
  const [open, setOpen] = useState(false);
  const [editId, setEditId] = useState("");
  const [used, setUsed] = useState(false);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState("ASSET");
  const [chequeTemplateId, setChequeTemplateId] = useState("");
  const [reportGroup, setReportGroup] = useState("");
  const [pnlGroup, setPnlGroup] = useState("");
  const [keepRole, setKeepRole] = useState(false);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [err, setErr] = useState("");
  const groups = leafGroups();
  const rows = useMemo(() => list.data || [], [list.data]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => `${row.code} ${row.name} ${row.type}`.toLowerCase().includes(q));
  }, [rows, query]);

  function reset() {
    setEditId("");
    setUsed(false);
    setCode("");
    setName("");
    setType("ASSET");
    setChequeTemplateId("");
    setReportGroup("");
    setPnlGroup("");
    setKeepRole(false);
    setErr("");
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">Chart of accounts</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" type="button" onClick={() => setCollapsed(new Set(allGroupIds(CHART_TREE)))}>Collapse all</Button>
          <Button variant="secondary" type="button" onClick={() => setCollapsed(new Set())}>Expand all</Button>
          <ExcelExportButton screen="accounts" />
          {can("accounts", "add") && <Button type="button" onClick={() => { reset(); setOpen(true); }}><Plus className="h-4 w-4" /> Account</Button>}
        </div>
      </div>
      {err && !open ? <Alert tone="danger">{err}</Alert> : null}
      <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search accounts by code or name" />
      <Card className="overflow-x-auto p-0">
        <div className="grid grid-cols-[minmax(0,1fr)_7rem_11rem_3rem] gap-2 border-b border-border px-3 py-2 text-xs uppercase text-subtle">
          <span>Account</span><span>Code</span><span className="text-right">Balance</span><span className="text-right">Actions</span>
        </div>
        {CHART_TREE.map((node) => (
          <ChartBranch
            key={node.id}
            node={node}
            depth={0}
            rows={shown}
            collapsed={collapsed}
            searching={query.trim().length > 0}
            onToggle={(id) => setCollapsed((prev) => {
              const next = new Set(prev);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            })}
            onEdit={(row) => { setEditId(row.id); setUsed(row.used); setCode(row.code); setName(row.name); setType(row.type); setChequeTemplateId(row.chequeTemplateId || ""); setReportGroup(row.reportGroup || reportGroupFor(row.code, row.type)); setPnlGroup(row.pnlGroup || ""); setKeepRole(false); setErr(""); setOpen(true); }}
            onDelete={async (row) => {
              const pin = await confirmHiSecDelete(`Delete account ${row.code} ${row.name}?`);
              if (!pin) return;
              try { await deleteAccount({ data: { id: row.id, hiSecPin: pin } }); list.refetch(); } catch (e) { setErr(e instanceof Error ? e.message : "Delete failed"); }
            }}
            canEdit={can("accounts", "edit")}
            canDelete={rowDeleteAllowed(can, settings, "accounts")}
          />
        ))}
      </Card>
      <p className="text-sm text-muted">VAT (PAYABLE) is the sales VAT account. Federal Tax Authority - Payable is only the net amount after you post a settlement journal. Sales invoices do not use that settlement account.</p>
      {open && (
        <div className="fixed inset-0 z-40 grid place-items-center bg-ink/40 p-4">
          <Card className="w-full max-w-md space-y-3">
            <h2 className="font-semibold">{editId ? "Edit account" : "New account"}</h2>
            {err && <Alert tone="danger">{err}</Alert>}
            {used && <p className="text-xs text-muted">This account has journal activity — code and type stay locked. Name can still be changed.</p>}
            <Field label="Code"><Input value={code} onChange={(e) => setCode(e.target.value)} disabled={used} /></Field>
            <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Type">
              <Select value={type} onChange={(e) => setType(e.target.value)} disabled={used}>
                <option>ASSET</option><option>LIABILITY</option><option>EQUITY</option><option>REVENUE</option><option>EXPENSE</option>
              </Select>
            </Field>
            <Field label="Group">
              <Select value={reportGroup} onChange={(e) => { setReportGroup(e.target.value); setKeepRole(false); }}>
                {groups.filter((group) => groupFitsType(group.id, type) || group.id === reportGroup).map((group) => <option key={group.id} value={group.id}>{group.label}</option>)}
              </Select>
              <p className="mt-1 text-xs text-muted">
                {resolvePlacement({ code, type, reportGroup, pnlGroup, retainOverride: keepRole }).label}
              </p>
              {resolvePlacement({ code, type, reportGroup, pnlGroup, retainOverride: false }).conflict ? (
                <label className="mt-1 flex items-center gap-2 text-xs text-muted">
                  <input type="checkbox" checked={keepRole} onChange={(e) => setKeepRole(e.target.checked)} />
                  Keep the saved presentation role. Leave this unticked to follow the head above.
                </label>
              ) : null}
            </Field>
            {type === "ASSET" && code.startsWith("100") && code !== "1005" ? (
              <Field label="Default cheque template">
                <Select value={chequeTemplateId} onChange={(e) => setChequeTemplateId(e.target.value)}>
                  <option value="">None</option>
                  {(chequeTpl.data?.templates || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </Select>
              </Field>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" type="button" onClick={() => { setOpen(false); reset(); }}>Cancel</Button>
              <Button type="button" onClick={async () => {
                try {
                  setErr("");
                  const place = resolvePlacement({ code, type, reportGroup, pnlGroup, retainOverride: keepRole });
                  if (reportGroup && !groupFitsType(reportGroup, type)) {
                    setErr("That head does not match this account type.");
                    return;
                  }
                  await saveAccount({ data: { id: editId || undefined, code, name, type, chequeTemplateId, reportGroup, clearPnlGroup: place.conflict && !keepRole } });
                  setOpen(false);
                  reset();
                  list.refetch();
                } catch (e) {
                  setErr(e instanceof Error ? e.message : "Save failed");
                }
              }}>Save</Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

type AccountRow = {
  id: string;
  code: string;
  name: string;
  type: string;
  isSystem: boolean;
  used: boolean;
  balance: number;
  chequeTemplateId?: string;
  reportGroup?: string;
  pnlGroup?: string;
  parentId?: string;
  accountKind?: string;
};

function allGroupIds(nodes: ChartNode[]): string[] {
  return nodes.flatMap((node) => [node.id, ...(node.children ? allGroupIds(node.children) : [])]);
}

function leafIds(node: ChartNode): string[] {
  if (!node.children?.length) return [node.id];
  return node.children.flatMap(leafIds);
}

function rowsFor(node: ChartNode, rows: AccountRow[]) {
  const ids = new Set(leafIds(node));
  return rows.filter((row) => ids.has(row.reportGroup || reportGroupFor(row.code, row.type)));
}

function moneySide(type: string, balance: number) {
  const side = balanceSide(type, balance);
  return `${formatCurrency(side.amount)} ${side.side}`;
}

function ChartBranch({
  node, depth, rows, collapsed, searching, onToggle, onEdit, onDelete, canEdit, canDelete,
}: {
  node: ChartNode;
  depth: number;
  rows: AccountRow[];
  collapsed: Set<string>;
  searching: boolean;
  onToggle: (id: string) => void;
  onEdit: (row: AccountRow) => void;
  onDelete: (row: AccountRow) => void;
  canEdit: boolean;
  canDelete: boolean;
}) {
  const mine = rowsFor(node, rows);
  if (!mine.length) return null;
  const open = searching || !collapsed.has(node.id);
  const total = mine.reduce((sum, row) => sum + (Number(row.balance) || 0), 0);
  const direct = node.children ? [] : mine;
  return (
    <div>
      <button type="button" className="grid w-full grid-cols-[minmax(0,1fr)_7rem_11rem_3rem] items-center gap-2 border-b border-border px-3 py-2 text-left text-sm font-medium hover:bg-muted/40" onClick={() => onToggle(node.id)}>
        <span className="flex min-w-0 items-center gap-1" style={{ paddingLeft: depth * 18 }}>{open ? <ChevronDown className="h-4 w-4 shrink-0" /> : <ChevronRight className="h-4 w-4 shrink-0" />}{node.label}</span>
        <span />
        <span className="text-right tabular-nums">{moneySide(node.normal, total)}</span>
        <span />
      </button>
      {open && node.children?.map((child) => (
        <ChartBranch key={child.id} node={child} depth={depth + 1} rows={rows} collapsed={collapsed} searching={searching} onToggle={onToggle} onEdit={onEdit} onDelete={onDelete} canEdit={canEdit} canDelete={canDelete} />
      ))}
      {open && direct.map((row) => (
        <div key={row.id} className="grid grid-cols-[minmax(0,1fr)_7rem_11rem_3rem] items-center gap-2 border-b border-border px-3 py-2 text-sm">
          <div className="min-w-0" style={{ paddingLeft: 22 + depth * 18 + (row.parentId ? 18 : 0) }}>
            <div className="truncate">{row.name}{row.isSystem ? <span className="ml-2 text-[10px] uppercase text-subtle">system</span> : null}{row.parentId ? <span className="ml-2 text-[10px] uppercase text-muted">under parent</span> : null}{row.accountKind === "fixed-asset" && !row.parentId && row.code !== "4001" && row.code !== "4002" && row.code !== "4003" && row.code !== "4004" ? <span className="ml-2 text-[10px] uppercase text-muted">unassigned</span> : null}</div>
          </div>
          <span className="font-mono text-xs">{row.code}</span>
          <span className="text-right tabular-nums">{moneySide(row.type, Number(row.balance) || 0)}</span>
          <div className="flex justify-end" onClick={(event) => event.stopPropagation()}>
            <RowMenu
              label={`Actions for account ${row.code}`}
              items={[
                canEdit ? { key: "edit", label: "Edit", onSelect: () => onEdit(row) } : null,
                { key: "led", label: "Account Ledger", onSelect: () => openAppPath(reportDrillPath({ tab: "ledger", code: row.code }), docWindowKey("ledger", row.code), `${row.code} ledger`, true) },
                !row.used && canDelete ? { key: "del", label: "Delete", destructive: true, onSelect: () => onDelete(row) } : null,
              ]}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
