import { ResizableListTable } from "@/components/list-column-resize";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { getQuotation } from "@/lib/server/quotes";
import { quotationReference } from "@/lib/quotation-reference";
import { Alert, Button, Card, Field, Input, Select, Textarea } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { useApp } from "@/lib/use-app";
import { nid } from "@/lib/ids";
import { localTodayISO, formatCurrency } from "@/lib/utils";
import {
  manufacturingOverview,
  previewManufacturing,
  saveManufacturingBOM,
  setManufacturingBOMStatus,
  saveManufacturingOperation,
  reverseManufacturingOperation,
  type ManufacturingInput,
} from "@/lib/server/manufacturing";
import { ManufacturingSettings } from "@/components/manufacturing-settings";
import { designSheet } from "@/lib/list-packs";
import {
  downloadExcel,
  printHtml,
  reportFrame,
  htmlEscape,
} from "@/lib/report-export";
export const Route = createFileRoute("/_authed/manufacturing")({
  validateSearch: (s: Record<string, unknown>) => ({
    fromQuotation: typeof s.fromQuotation === "string" ? s.fromQuotation : undefined,
  }),
  component: Page,
});
const blank = (): ManufacturingInput => ({
  requestId: nid(),
  kind: "BUILD",
  date: localTodayISO(),
  bomId: "",
  quantity: 1,
  reference: "",
  supervisor: "",
  reason: "",
  recovered: {},
});
function Page() {
  const { can, settings } = useApp(),
    qc = useQueryClient();
  const { fromQuotation } = Route.useSearch();
  const source = useQuery({
    queryKey: ["manufacturing-source", fromQuotation],
    queryFn: () => getQuotation({ data: { id: fromQuotation! } }),
    enabled: Boolean(fromQuotation) && can("quotations", "view"),
  });
  const q = useQuery({
    queryKey: ["manufacturing"],
    queryFn: () => manufacturingOverview(),
    enabled: can("manufacturing", "view"),
  });
  const [tab, setTab] = useState("build"),
    [draft, setDraft] = useState(blank),
    [preview, setPreview] = useState<Awaited<ReturnType<typeof previewManufacturing>> | null>(null);
  const [bomItem, setBomItem] = useState(""),
    [bomName, setBomName] = useState(""),
    [bomLines, setBomLines] = useState<Array<{ itemId: string; quantity: number }>>([]),
    [approve, setApprove] = useState(false);
  const [error, setError] = useState(""),
    [info, setInfo] = useState(""),
    [busy, setBusy] = useState(false),
    [ask, setAsk] = useState<"post" | "reverse" | null>(null),
    [reverseId, setReverseId] = useState(""),
    [reverseReason, setReverseReason] = useState("");
  const data = q.data,
    items = data?.items || [],
    boms = data?.boms || [],
    operations = data?.operations || [];
  const postingBom = boms.find(b => b.id === draft.bomId);
  const assembly = items.filter((i) => i.is_assembly),
    components = items.filter((i) => !i.is_assembly),
    approved = boms.filter(
      (b) => b.status === "APPROVED" || (draft.kind === "UNBUILD" && b.status === "RETIRED"),
    );
  useEffect(() => {
    if (!source.data || !q.data?.enabled) return;
    setDraft((d) => {
      if (d.quotationId || d.id) return d;
      const candidates = q.data!.boms.filter(
        (b) => b.status === "APPROVED" && source.data!.items.some((i) => i.itemId === b.item_id),
      );
      const only = candidates.length === 1 ? candidates[0] : null;
      const quantity = only
        ? source
            .data!.items.filter((i) => i.itemId === only.item_id)
            .reduce((n, i) => n + i.quantity * (i.unitFactor || 1), 0)
        : 1;
      return {
        ...d,
        quotationId: source.data!.id,
        reference: quotationReference("", source.data!.quotationNo, source.data!.quotationDate),
        bomId: only?.id || "",
        quantity: Number.isSafeInteger(quantity) && quantity > 0 ? quantity : 1,
      };
    });
  }, [source.data, q.data]);
  const readOnly = Boolean(
    draft.id && operations.find((o) => o.id === draft.id)?.status !== "DRAFT",
  );
  const update = (patch: Partial<ManufacturingInput>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setPreview(null);
    setInfo("");
  };
  async function perform(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setInfo("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Manufacturing action failed");
    } finally {
      setBusy(false);
    }
  }
  async function check() {
    setPreview(await previewManufacturing({ data: draft }));
  }
  async function save(post = false) {
    const r = await saveManufacturingOperation({ data: { draft, post } });
    await qc.invalidateQueries({ queryKey: ["manufacturing"] });
    if (post) {
      setDraft(blank());
      setPreview(null);
      setTab("register");
    } else
      setDraft((d) => ({
        ...d,
        id: r.id,
        version: "version" in r ? Number(r.version) : d.version,
      }));
    setInfo(
      post
        ? `${r.number} posted. Stock and journal saved together.`
        : "Draft saved. Stock and accounts unchanged.",
    );
  }
  if (!can("manufacturing", "view"))
    return (
      <Alert tone="danger">
        Manufacturing permission is required. Ask Admin to grant access in Users.
      </Alert>
    );
  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm text-muted">Inventory</p>
          <h1 className="text-2xl font-bold">Manufacturing</h1>
          <p className="text-sm text-muted">
            Build finished machines from stock components. Costs include materials only.
          </p>
        </div>
        <Link to="/inventory" search={{ create: true }}>
          + New item / Assembly
        </Link>
      </div>
      {(error || q.error || source.error) && (
        <Alert tone="danger">{error || q.error?.message || source.error?.message}</Alert>
      )}
      {info && <Alert tone="success">{info}</Alert>}
      {q.isPending ? (
        <p>Loading Manufacturing…</p>
      ) : !data?.enabled ? (
        <ManufacturingSettings />
      ) : (
        <>
          <nav className="flex flex-wrap gap-2" aria-label="Manufacturing tabs">
            {[
              ["build", "Build / Unbuild"],
              ["boms", "Bills of materials"],
              ["register", "Production register"],
              ["settings", "Settings"],
            ].map(([id, label]) => (
              <Button
                key={id}
                variant={tab === id ? "primary" : "secondary"}
                onClick={() => setTab(id)}
              >
                {label}
              </Button>
            ))}
          </nav>
          {source.data && (
            <Card>
              <b>Source: {source.data.quotationNo}</b>
              <p className="text-sm text-muted">
                {source.data.customerName} · {source.data.quotationDate}. Review the selected BOM
                and quantity; preparing this draft does not change the quotation or stock.
              </p>
            </Card>
          )}
          {tab === "settings" && <ManufacturingSettings />}
          {tab === "boms" && (
            <>
              <Card className="space-y-4">
                <h2 className="font-semibold">New bill of materials version</h2>
                <p className="text-sm text-muted">
                  Each version is retained. Component quantities use the item's base stock unit, per
                  one finished machine. Prices and stock are not changed here.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Assembly item">
                    <SearchSelect
                      items={assembly}
                      value={bomItem}
                      getCode={(i) => i.code || ""}
                      getLabel={(i) => i.name}
                      onChange={(id) => setBomItem(id)}
                      placeholder="Choose an Assembly item"
                    />
                  </Field>
                  <Field label="BOM name">
                    <Input value={bomName} onChange={(e) => setBomName(e.target.value)} />
                  </Field>
                </div>
                <div className="overflow-x-auto">
                  <ResizableListTable listId="assemblies" className="w-full text-sm">
                    <thead>
                      <tr>
                        <th className="text-left">Component</th>
                        <th>Quantity per machine</th>
                        <th>Base unit</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {bomLines.map((l, index) => (
                        <tr key={index}>
                          <td className="min-w-64 p-2">
                            <SearchSelect
                              items={components}
                              value={l.itemId}
                              getCode={(i) => i.code || ""}
                              getLabel={(i) => i.name}
                              onChange={(id) =>
                                setBomLines((v) =>
                                  v.map((r, n) => (n === index ? { ...r, itemId: id } : r)),
                                )
                              }
                            />
                          </td>
                          <td className="p-2">
                            <Input
                              type="number"
                              min="0"
                              step="0.0001"
                              value={l.quantity}
                              onChange={(e) =>
                                setBomLines((v) =>
                                  v.map((r, n) =>
                                    n === index ? { ...r, quantity: Number(e.target.value) } : r,
                                  ),
                                )
                              }
                            />
                          </td>
                          <td>{items.find((i) => i.id === l.itemId)?.unit}</td>
                          <td>
                            <Button
                              variant="secondary"
                              onClick={() => setBomLines((v) => v.filter((_, n) => n !== index))}
                            >
                              Remove
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </ResizableListTable>
                </div>
                <Button
                  variant="secondary"
                  onClick={() => setBomLines((v) => [...v, { itemId: "", quantity: 1 }])}
                >
                  + Add component
                </Button>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={approve}
                    disabled={!can("manufacturingApprove", "view")}
                    onChange={(e) => setApprove(e.target.checked)}
                  />
                  Approve this BOM version
                </label>
                <Button
                  disabled={busy || !can("manufacturing", "edit")}
                  onClick={() =>
                    void perform(async () => {
                      const r = await saveManufacturingBOM({
                        data: { itemId: bomItem, name: bomName, lines: bomLines, approve },
                      });
                      await qc.invalidateQueries({ queryKey: ["manufacturing"] });
                      setInfo(
                        `BOM version ${r.version} saved${approve ? " and approved" : " as a draft"}.`,
                      );
                      setBomLines([]);
                      setBomName("");
                    })
                  }
                >
                  Save new version
                </Button>
              </Card>
              <Card className="space-y-3">
                <h2 className="font-semibold">BOM versions</h2>
                {boms.map((b) => (
                  <div key={b.id} className="flex flex-wrap justify-between gap-2 border-b py-3">
                    <div>
                      <b>
                        {b.code} · {b.item_name}
                      </b>
                      <p className="text-sm">
                        {b.name} · v{b.version} · {b.status} · {b.lines.length} components
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {b.status !== "RETIRED" && can("manufacturingApprove", "view") && (
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            void perform(async () => {
                              await setManufacturingBOMStatus({
                                data: {
                                  id: b.id,
                                  status: b.status === "DRAFT" ? "APPROVED" : "RETIRED",
                                },
                              });
                              await qc.invalidateQueries({ queryKey: ["manufacturing"] });
                              setInfo(
                                "BOM status updated. Existing production snapshots are unchanged.",
                              );
                            })
                          }
                        >
                          {b.status === "DRAFT" ? "Approve" : "Retire"}
                        </Button>
                      )}
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setBomItem(b.item_id);
                          setBomName(b.name);
                          setBomLines(
                            b.lines.map((l: any) => ({ itemId: l.itemId, quantity: l.quantity })),
                          );
                          setApprove(false);
                          setInfo("Copied into a new version. The saved version is unchanged.");
                        }}
                      >
                        Copy to new version
                      </Button>
                    </div>
                  </div>
                ))}
              </Card>
            </>
          )}
          {tab === "build" && (
            <>
              <Card className="space-y-4">
                <div className="flex flex-wrap justify-between gap-3">
                  <h2 className="font-semibold">
                    {draft.kind === "BUILD" ? "Build assembly" : "Unbuild assembly"}
                  </h2>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setDraft(blank());
                      setPreview(null);
                      setInfo("");
                    }}
                  >
                    New operation
                  </Button>
                </div>
                <fieldset disabled={readOnly || busy} className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-3">
                    <Field label="Action">
                      <Select
                        value={draft.kind}
                        onChange={(e) =>
                          update({
                            kind: e.target.value as "BUILD" | "UNBUILD",
                            sourceBuildId: "",
                            recovered: {},
                          })
                        }
                      >
                        <option value="BUILD">Build</option>
                        <option value="UNBUILD">Unbuild</option>
                      </Select>
                    </Field>
                    <Field label="Date">
                      <Input
                        type="date"
                        value={draft.date}
                        onChange={(e) => update({ date: e.target.value })}
                      />
                    </Field>
                    <Field label="Quantity of machines">
                      <Input
                        type="number"
                        min="1"
                        step="1"
                        value={draft.quantity}
                        onChange={(e) =>
                          update({ quantity: Number(e.target.value), recovered: {} })
                        }
                      />
                    </Field>
                  </div>
                  <Field label="Approved assembly / bill of materials">
                    <Select
                      value={draft.bomId}
                      onChange={(e) =>
                        update({ bomId: e.target.value, sourceBuildId: "", recovered: {} })
                      }
                    >
                      <option value="">Choose a BOM</option>
                      {approved.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.code} · {b.item_name} · {b.name} v{b.version}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {draft.kind === "UNBUILD" && (
                    <>
                      <Field label="Source build">
                        <Select
                          value={draft.sourceBuildId || ""}
                          onChange={(e) => update({ sourceBuildId: e.target.value, recovered: {} })}
                        >
                          <option value="">Choose the source build</option>
                          {operations
                            .filter(
                              (o) =>
                                o.kind === "BUILD" &&
                                o.status === "POSTED" &&
                                o.bom_id === draft.bomId,
                            )
                            .map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.number} · {o.item_name} · {o.quantity} machines
                              </option>
                            ))}
                        </Select>
                      </Field>
                      <p className="text-sm text-muted">
                        Return only components actually recovered. Missing or damaged value is
                        posted to the chosen loss account. A sold machine must first be physically
                        returned to stock.
                      </p>
                      <Field label="Expense account for unrecovered value">
                        <Select
                          value={draft.lossAccount || ""}
                          onChange={(e) => update({ lossAccount: e.target.value })}
                        >
                          <option value="">Choose if any components are missing</option>
                          {data.accounts.map((a) => (
                            <option key={a.code} value={a.code}>
                              {a.code} · {a.name}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    </>
                  )}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Reference / quotation number">
                      <Input
                        value={draft.reference || ""}
                        onChange={(e) => update({ reference: e.target.value })}
                      />
                    </Field>
                    <Field label="Supervisor">
                      <Input
                        value={draft.supervisor || ""}
                        onChange={(e) => update({ supervisor: e.target.value })}
                      />
                    </Field>
                  </div>
                  <Field label="Reason / notes">
                    <Textarea
                      value={draft.reason || ""}
                      onChange={(e) => update({ reason: e.target.value })}
                    />
                  </Field>
                </fieldset>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    disabled={busy || readOnly || !draft.bomId}
                    onClick={() => void perform(check)}
                  >
                    Check availability & cost
                  </Button>
                  <Button
                    variant="secondary"
                    disabled={busy || readOnly || !can("manufacturing", draft.id ? "edit" : "add")}
                    onClick={() => void perform(() => save())}
                  >
                    Save draft
                  </Button>
                  <Button
                    disabled={
                      busy ||
                      readOnly ||
                      !can("manufacturingPost", "view") ||
                      (draft.kind === "UNBUILD" && !can("manufacturingUnbuild", "view"))
                    }
                    onClick={() => setAsk("post")}
                  >
                    {draft.kind === "BUILD" ? "Post build" : "Post unbuild"}
                  </Button>
                </div>
              </Card>
              {readOnly &&
                (() => {
                  const op = operations.find((o) => o.id === draft.id)!;
                  const snap = op.snapshot,
                    rows = snap.lines as Array<{
                      code: string;
                      name: string;
                      quantity: number;
                      unit: string;
                      cost: number;
                    }>;
                  return (
                    <Card className="space-y-3">
                      <div className="flex flex-wrap justify-between gap-3">
                        <h2 className="font-semibold">
                          Saved build sheet · {op.number} · {op.status}
                        </h2>
                        <Button
                          variant="secondary"
                          onClick={() => {
                            const body = `<p>${htmlEscape(snap.assembly.name)} · ${htmlEscape(op.kind)} · ${htmlEscape(String(op.operation_date).slice(0, 10))}</p><p>BOM ${htmlEscape(snap.bom.name)} v${Number(snap.bom.version)} · Quantity ${Number(op.quantity)}</p><p>${htmlEscape(op.reference)} · Supervisor: ${htmlEscape(op.supervisor)}</p><table><thead><tr><th>Component</th><th>Quantity</th><th>Unit</th><th>Recorded cost</th></tr></thead><tbody>${rows.map((l) => `<tr><td>${htmlEscape(l.code || "")} ${htmlEscape(l.name)}</td><td>${l.quantity}</td><td>${htmlEscape(l.unit)}</td><td>${htmlEscape(formatCurrency(l.cost))}</td></tr>`).join("")}</tbody></table><p>Material cost ${htmlEscape(formatCurrency(Number(op.cost)))} · Recovered ${htmlEscape(formatCurrency(Number(op.recovered_cost)))} · Loss ${htmlEscape(formatCurrency(Number(op.loss)))}</p><p>${htmlEscape(op.reason)}. Labour and overhead excluded.</p>`;
                            printHtml(
                              `Manufacturing ${op.number}`,
                              reportFrame(`Manufacturing ${op.number}`, settings, body, { currency: settings?.currency }),
                              { onError: setError },
                            );
                          }}
                        >
                          Print / PDF build sheet
                        </Button>
                      </div>
                      <p className="text-sm">
                        {snap.assembly.name} · BOM {snap.bom.name} v{snap.bom.version} ·{" "}
                        {op.quantity} machines
                      </p>
                      <div className="overflow-x-auto">
                        <ResizableListTable listId="manufacturing-operation-lines" className="w-full text-sm">
                          <thead>
                            <tr>
                              <th className="text-left">Component snapshot</th>
                              <th>Quantity</th>
                              <th>Recorded cost</th>
                            </tr>
                          </thead>
                          <tbody>
                            {rows.map((l) => (
                              <tr key={l.code} className="border-t">
                                <td className="py-2">
                                  {l.code} · {l.name}
                                </td>
                                <td className="text-center">
                                  {l.quantity} {l.unit}
                                </td>
                                <td className="text-right">{formatCurrency(l.cost)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </ResizableListTable>
                      </div>
                      <p className="text-sm">
                        Material cost {formatCurrency(Number(op.cost))} · Recovered{" "}
                        {formatCurrency(Number(op.recovered_cost))} · Loss{" "}
                        {formatCurrency(Number(op.loss))}
                      </p>
                      {op.reversal_reason && (
                        <p className="text-sm">Reversal reason: {op.reversal_reason}</p>
                      )}
                    </Card>
                  );
                })()}
              {preview && (
                <Card className="space-y-4">
                  <div className="grid gap-3 sm:grid-cols-4">
                    {[
                      ["Finished on hand", preview.onHand],
                      ["Maximum buildable", preview.maxBuild],
                      ["New finished quantity", preview.newOnHand],
                      ["Estimated material cost", formatCurrency(preview.estimate)],
                    ].map(([label, value]) => (
                      <div key={label} className="rounded-lg border p-3">
                        <p className="text-xs text-muted">{label}</p>
                        <b>{value}</b>
                      </div>
                    ))}
                  </div>
                  <p className="text-xs text-muted">
                    Preview only. Stock is checked again when posting. No reservations, labour or
                    overhead are included. Actual issue cost follows the company stock method.
                  </p>
                  <div className="overflow-x-auto">
                    <ResizableListTable listId="manufacturing-operations" className="w-full text-sm">
                      <thead>
                        <tr>
                          <th className="text-left">Component</th>
                          <th>Required</th>
                          <th>On hand</th>
                          <th>Shortage</th>
                          {draft.kind === "UNBUILD" && <th>Recovered</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {preview.lines.map((l) => (
                          <tr key={l.itemId} className="border-t">
                            <td className="py-3">
                              {l.code} · {l.name}
                            </td>
                            <td className="text-center">
                              {l.required} {l.unit}
                            </td>
                            <td className="text-center">{l.onHand}</td>
                            <td className="text-center">{l.shortage || "—"}</td>
                            {draft.kind === "UNBUILD" && (
                              <td className="w-28">
                                <Input
                                  type="number"
                                  min="0"
                                  max={l.required}
                                  step="0.0001"
                                  disabled={readOnly}
                                  value={draft.recovered?.[l.itemId] ?? l.required}
                                  onChange={(e) =>
                                    setDraft((d) => ({
                                      ...d,
                                      recovered: {
                                        ...d.recovered,
                                        [l.itemId]: Number(e.target.value),
                                      },
                                    }))
                                  }
                                />
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </ResizableListTable>
                  </div>
                </Card>
              )}
            </>
          )}
          {tab === "register" && (
            <Card className="space-y-4">
              <div className="flex flex-wrap justify-between gap-2">
                <h2 className="font-semibold">Production register</h2>
                <Button
                  variant="secondary"
                  onClick={() =>
                    void perform(async () => {
                      await downloadExcel("Manufacturing", [
                        designSheet(
                          "production-register",
                          ["document", "action", "status", "date", "item", "qty", "material", "recovered", "loss", "reference"],
                          operations.map((o) => [o.number || "Draft", o.kind, o.status, String(o.operation_date).slice(0, 10), o.item_name, o.quantity, o.cost, o.recovered_cost, o.loss, o.reference]),
                          { name: "Production", company: settings?.company_name || undefined },
                        ),
                      ]);
                    })
                  }
                >
                  Export Excel
                </Button>
              </div>
              <div className="overflow-x-auto">
                <ResizableListTable listId="manufacturing-scrap" className="w-full text-sm">
                  <thead>
                    <tr>
                      <th>Document</th>
                      <th>Item / reference</th>
                      <th>Qty</th>
                      <th>Cost</th>
                      <th>Status</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {operations.map((o) => (
                      <tr key={o.id} className="border-t">
                        <td className="p-3">
                          {o.number || "Draft"}
                          <p className="text-xs">
                            {o.kind} · {String(o.operation_date).slice(0, 10)}
                          </p>
                        </td>
                        <td>
                          {o.item_name}
                          <p className="text-xs">{o.reference}</p>
                        </td>
                        <td>{o.quantity}</td>
                        <td>
                          {formatCurrency(Number(o.cost))}
                          {Number(o.loss) > 0 && (
                            <p className="text-xs">Loss {formatCurrency(Number(o.loss))}</p>
                          )}
                        </td>
                        <td>{o.status}</td>
                        <td className="space-x-2">
                          <Button
                            variant="secondary"
                            onClick={() => {
                              setDraft({ ...o.snapshot.draft, id: o.id, version: o.version });
                              setPreview(null);
                              setTab("build");
                            }}
                          >
                            Open
                          </Button>
                          {o.status === "POSTED" &&
                            can("manufacturing", "delete") &&
                            can("manufacturingUnbuild", "view") && (
                              <Button
                                variant="secondary"
                                onClick={() => {
                                  setReverseId(o.id);
                                  setReverseReason("");
                                  setAsk("reverse");
                                }}
                              >
                                Reverse
                              </Button>
                            )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </ResizableListTable>
              </div>
              <p className="text-xs text-muted">
                Posted operations keep their BOM and component snapshots. Correction requires no
                later stock activity; physical dismantling uses a new Unbuild.
              </p>
            </Card>
          )}
        </>
      )}
      {ask && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4">
          <Card
            className="w-full max-w-lg space-y-4"
            role="dialog"
            aria-modal="true"
            aria-label={ask === "post" ? "Confirm manufacturing posting" : "Reverse manufacturing"}
          >
            <h2 className="font-semibold">
              {ask === "post" ? "Post stock and accounting entries?" : "Reverse this operation?"}
            </h2>
            {ask === "post" && postingBom && <p>{draft.kind === "BUILD" ? "Build" : "Unbuild"} {draft.quantity} × {postingBom.item_name} · {postingBom.name} v{postingBom.version}</p>}
            <p className="text-sm">
              {ask === "post"
                ? "This consumes stock and records its actual material cost. Labour and overhead are excluded."
                : "The original document stays in the register. Later stock activity must be reversed first."}
            </p>
            {error && <Alert tone="danger">{error}</Alert>}
            {ask === "reverse" && (
              <Field label="Correction reason">
                <Textarea
                  value={reverseReason}
                  onChange={(e) => setReverseReason(e.target.value)}
                />
              </Field>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" disabled={busy} onClick={() => setAsk(null)}>
                Cancel
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  void perform(async () => {
                    // Fix 345: the dialog stays open when the action is refused, so the reason can be corrected and Confirm pressed again
                    if (ask === "post") {
                      await save(true);
                      setAsk(null);
                    } else {
                      await reverseManufacturingOperation({
                        data: { id: reverseId, reason: reverseReason },
                      });
                      await qc.invalidateQueries({ queryKey: ["manufacturing"] });
                      setAsk(null);
                      setInfo(
                        "Operation reversed with its accounting reversal. Original history retained.",
                      );
                    }
                  })
                }
              >
                Confirm
              </Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
