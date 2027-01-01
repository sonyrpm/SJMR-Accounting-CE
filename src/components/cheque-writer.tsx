import { partyContactHint } from "@/lib/party-contact";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Field, Input, Select, Textarea, FormDialog } from "@/components/ui";
import { SearchSelect } from "@/components/search-select";
import { Group, GroupsBar, TabBar, useWide } from "@/components/cheque-groups";
import { TemplatePrinter } from "@/components/template-printer";
import { useApp } from "@/lib/use-app";
import { listCustomers, listSuppliers } from "@/lib/server/masters";
import { loadChequePrint } from "@/lib/server/cheque-print";
import { drawChequePreview, photoToPng } from "@/lib/cheque-preview-draw";
import {
  getChequeWriter,
  chequeWriterPrinters,
  renderChequeWriter,
  outputChequeWriter,
  saveChequeWriter,
  chequeWriterImage,
} from "@/lib/server/cheque-writer";
import {
  chequeFieldLabel,
  crossingStart,
  defaultCalibration,
  dragKeys,
  dragLabel,
  existingKeys,
  MOVE_PARTS,
  moveFields,
  nextChequeNumber,
  resetCrossing,
  type Calibration,
  type WriterConfig,
  type WriterValues,
  type NativeLayout,
  type EnginePreview,
} from "@/lib/cheque-writer-model";

import { keepArabicName, suggestArabic } from "@/lib/arabic-names";

const GROUP_IDS = [
  "cw-cheque",
  "cw-payee",
  "cw-amount",
  "cw-cross",
  "cw-move",
  "cw-cal",
  "cw-text",
  "cw-printer",
  "cw-photo",
  "cw-library",
];
const message = (error: unknown) =>
  error instanceof Error ? error.message : "Cheque operation failed.";
const localDate = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}
/** A short fingerprint of what the layout settings hold, without hashing the whole photo each time. */
function settingsSnap(layout: NativeLayout | null, cal: Calibration, layoutId: string) {
  // The crossing start choice is part of the settings: an unset one reads as the standard start.
  const image = layout?.background_image;
  return JSON.stringify({
    layoutId,
    cal: { ...cal, crossingDefaults: crossingStart(cal) },
    layout: layout && {
      ...layout,
      background_image: image
        ? {
            format: image.format,
            n: image.data.length,
            a: image.data.slice(0, 48),
            z: image.data.slice(-48),
          }
        : undefined,
    },
  });
}
function Tick({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input
        className="mt-1"
        type="checkbox"
        checked={value}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

export function ChequeWriter({ paymentId }: { paymentId?: string } = {}) {
  const { can, staff } = useApp();
  // Field positions, layout import / export and the Cheque Printer import are developer options.
  const advanced = staff?.role === "SUPERADMIN";
  const wide = useWide("(min-width: 1024px)");
  const [tab, setTab] = useState<"write" | "template">("write"),
    [templateSeen, setTemplateSeen] = useState(false),
    [groupsKey, setGroupsKey] = useState(0);
  const desk = useQuery({
    queryKey: ["cheque-writer"],
    queryFn: () => getChequeWriter(),
    refetchOnWindowFocus: false,
  });
  const printers = useQuery({
    queryKey: ["cheque-writer-printers"],
    queryFn: () => chequeWriterPrinters(),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const payment = useQuery({
    queryKey: ["cheque-writer-payment", paymentId],
    enabled: !!paymentId,
    queryFn: () => loadChequePrint({ data: { paymentId } }),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const filled = useRef("");
  const [config, setConfig] = useState<WriterConfig | null>(null),
    [bankId, setBankId] = useState(""),
    [layoutId, setLayoutId] = useState("ADCB"),
    [layout, setLayout] = useState<NativeLayout | null>(null);
  const [cal, setCal] = useState<Calibration>(() => defaultCalibration());
  const [values, setValues] = useState<WriterValues>({
    number: "100001",
    payee: "",
    amount: "",
    date: localDate(),
    blankDate: false,
    crossed: true,
    crossing: 4,
    noBearer: false,
    payeeCaps: true,
    style: "spelled_fils",
    wording: null,
  });
  const [preview, setPreview] = useState<EnginePreview | null>(null),
    [previewBusy, setPreviewBusy] = useState(false),
    [previewError, setPreviewError] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const running = useRef(false);
  const [lang, setLang] = useState<"en" | "ar">("en"),
    [payeeAr, setPayeeArText] = useState(""),
    [hover, setHover] = useState<{ key: string; single: boolean } | null>(null),
    [dragging, setDragging] = useState("");
  // The English name the Arabic text on screen belongs to: another payee never keeps it, or the cheque would be
  // printed to the earlier payee.
  const arabicFor = useRef("");
  const setPayeeAr = (text: string, name: string) => {
    setPayeeArText(text);
    arabicFor.current = text.trim() ? name.trim() : "";
  };
  const payeeChanged = (name: string, picked = false) => {
    setValues((old) => ({ ...old, payee: name }));
    if (!keepArabicName(arabicFor.current, name, picked)) setPayeeAr("", "");
  };
  const [nameKind, setNameKind] = useState("all"),
    [nameQuery, setNameQuery] = useState("");
  // Layout settings are locked every time the screen opens. Unlock to change them; one Save stores them all.
  const [locked, setLocked] = useState(true),
    [base, setBase] = useState(""),
    [pending, setPending] = useState<{ run: () => void } | null>(null);
  const [isNew, setIsNew] = useState(false),
    [field, setField] = useState("mmPayee"),
    [deleteId, setDeleteId] = useState(""),
    [importMode, setImportMode] = useState("skip"),
    [followGuides, setFollowGuides] = useState(true);
  const drag = useRef<{
    x: number;
    y: number;
    w: number;
    h: number;
    cal: Calibration;
    key: string;
  } | null>(null);
  const customItems = useMemo(
    () => (config?.payees || []).map((name) => ({ id: name, name })),
    [config?.payees],
  );
  useEffect(() => {
    if (nameKind === "custom" && !config?.payees?.length) setNameKind("all");
  }, [nameKind, config?.payees]);
  const bank = desk.data?.banks.find((row) => row.id === bankId),
    canEdit = can("chequePrint", "edit"),
    canPrint =
      can("chequePrint", "view") && (can("vendorPayments", "add") || can("vendorPayments", "edit"));
  const setValue = <K extends keyof WriterValues>(key: K, value: WriterValues[K]) =>
    setValues((old) => ({ ...old, [key]: value }));
  const setCalibration = <K extends keyof Calibration>(key: K, value: Calibration[K]) =>
    setCal((old) => ({ ...old, [key]: value }));
  function selectBank(id: string, state = config) {
    const account = desk.data?.banks.find((row) => row.id === id);
    if (!account || !state) return;
    const saved = state.banks[account.id];
    const selected =
      saved?.layoutId && state.layouts[saved.layoutId]
        ? saved.layoutId
        : state.layouts.ADCB
          ? "ADCB"
          : Object.keys(state.layouts)[0];
    const nextCal = structuredClone(saved?.calibration[selected] || defaultCalibration(selected));
    setBankId(id);
    setLayoutId(selected);
    setLayout(structuredClone(state.layouts[selected]));
    setCal(nextCal);
    setValues((old) => ({ ...old, ...crossingStart(nextCal) }));
    setIsNew(false);
    setLocked(true);
    setBase(settingsSnap(state.layouts[selected], nextCal, selected));
  }
  function selectLayout(id: string, state = config) {
    if (!state?.layouts[id]) return;
    const nextCal = structuredClone(
      (bank && state.banks[bank.id]?.calibration[id]) || defaultCalibration(id),
    );
    setLayoutId(id);
    setLayout(structuredClone(state.layouts[id]));
    setCal(nextCal);
    setValues((old) => ({ ...old, ...crossingStart(nextCal) }));
    setIsNew(false);
    setBase(settingsSnap(state.layouts[id], nextCal, id));
  }
  // The calibration as it would be saved now: the crossing choices on screen become the bank's start choices.
  const liveCal: Calibration = {
    ...cal,
    crossingDefaults: {
      crossed: values.crossed,
      crossing: values.crossing as 1 | 2 | 3 | 4,
      noBearer: values.noBearer,
    },
  };
  const dirty = !locked && (isNew || settingsSnap(layout, liveCal, layoutId) !== base);
  // A change of bank account or layout while there are unsaved settings asks first.
  function guard(action: () => void) {
    if (dirty) setPending({ run: action });
    else action();
  }
  function unlockLayout() {
    setBase(settingsSnap(layout, liveCal, layoutId));
    setLocked(false);
    setNotice("");
  }
  function lockLayout() {
    guard(() => {
      if (config?.layouts[layoutId] && !isNew) selectLayout(layoutId);
      else if (bank) selectBank(bank.id);
      setLocked(true);
    });
  }
  useEffect(() => {
    if (!desk.data) return;
    setConfig(desk.data.config);
    if (desk.data.banks[0]) selectBank(desk.data.banks[0].id, desk.data.config);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- selectBank is rebuilt every render; this must run only when the desk data loads
  }, [desk.data]);
  useEffect(() => {
    if (cal.printer || !printers.data?.printers.length) return;
    const p = printers.data.printers.find((p) => p.is_default) || printers.data.printers[0];
    setCal((old) =>
      old.printer
        ? old
        : { ...old, printer: p.name, tray: p.default_tray || p.trays?.[0]?.name || old.tray },
    );
  }, [printers.data, cal.printer]);
  useEffect(() => {
    const data = payment.data;
    if (!paymentId || !data?.payment || !desk.data || filled.current === paymentId) return;
    filled.current = paymentId;
    const account =
      desk.data.banks.find((row) => data.payment && row.code === data.payment.bankCode) ||
      desk.data.banks.find((row) => data.payment && row.code === data.payment.cashAccount);
    if (account) selectBank(account.id, desk.data.config);
    setNameKind("typed");
    if (!keepArabicName(arabicFor.current, data.values.payee, true)) setPayeeAr("", "");
    setValues((old) => ({
      ...old,
      number: data.values.chequeNo || old.number,
      payee: data.values.payee,
      amount: data.values.amount ? String(data.values.amount) : "",
      date: data.values.date || old.date,
      blankDate: false,
      wording: null,
    }));
    setNotice(
      `Filled from payment ${data.payment.paymentNo}${account ? "" : ". Choose the bank account"}. Printing here does not change the payment or its PDC status.`,
    );
  // eslint-disable-next-line react-hooks/exhaustive-deps -- selectBank is rebuilt every render; this must fill once per payment, when its data loads
  }, [payment.data, paymentId, desk.data]);
  // A screen that stays open over midnight: a date that was still "today" moves to the new day; a chosen date stays.
  const openedDay = useRef(localDate());
  useEffect(() => {
    const look = () => {
      const before = openedDay.current,
        now = localDate();
      if (now === before) return;
      openedDay.current = now;
      setValues((old) => (old.date === before ? { ...old, date: now } : old));
    };
    const timer = window.setInterval(look, 30000);
    window.addEventListener("focus", look);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", look);
    };
  }, []);
  // The name that is printed: the English payee, or the Arabic name when the cheque is in Arabic.
  const printedPayee = lang === "ar" ? payeeAr : values.payee;
  const payload = useMemo(
    () =>
      bank && layout
        ? {
            bankId: bank.id,
            layout,
            calibration: cal,
            values: { ...values, payee: printedPayee },
            followGuides,
          }
        : null,
    [bank, layout, cal, values, followGuides, printedPayee],
  );
  const chooseLang = useCallback((next: "en" | "ar") => {
    setLang(next);
    setValues((old) => ({ ...old, style: next === "ar" ? "AR" : "spelled_fils", wording: null }));
  }, []);
  useEffect(() => {
    if (!payload) return;
    let active = true;
    setPreviewBusy(true);
    setPreviewError("");
    const timer = window.setTimeout(() => {
      void renderChequeWriter({ data: payload })
        .then(async ({ scene, ...rest }) => ({
          ...rest,
          png: await drawChequePreview(scene, payload.layout.background_image),
        }))
        .then((result) => {
          if (active) setPreview(result);
        })
        .catch((reason) => {
          if (active) setPreviewError(message(reason));
        })
        .finally(() => {
          if (active) setPreviewBusy(false);
        });
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [payload]);
  const names = useQuery({
    queryKey: ["cheque-writer-names", nameKind, nameQuery],
    enabled: nameKind !== "typed" && nameKind !== "custom",
    queryFn: async () => {
      const [customers, suppliers] = await Promise.all([
        nameKind !== "supplier" && can("customers", "view")
          ? listCustomers({ data: { q: nameQuery, limit: 80 } })
          : [],
        nameKind !== "customer" && can("vendors", "view")
          ? listSuppliers({ data: { q: nameQuery, limit: 80 } })
          : [],
      ]);
      return [
        ...customers.map((row) => ({
          id: `customer:${row.id}`,
          name: row.name,
          code: row.customer_code,
          hint: `Customer · ${partyContactHint(row)}`,
        })),
        ...suppliers.map((row) => ({
          id: `supplier:${row.id}`,
          name: row.name,
          code: row.supplier_code,
          hint: `Supplier · ${partyContactHint(row)}`,
        })),
      ];
    },
  });
  async function act(task: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await task();
    } catch (reason) {
      setError(message(reason));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  async function output(action: "direct" | "dialog" | "pdf") {
    if (!payload || !canPrint || previewBusy || previewError) return;
    await act(async () => {
      if (
        !printedPayee.trim() ||
        !values.number.trim() ||
        !(Number(values.amount.replaceAll(",", "")) > 0)
      )
        throw new Error(
          lang === "ar" && !payeeAr.trim()
            ? "Type the payee name in Arabic (or press Suggest)."
            : "Enter a payee, cheque number and positive amount.",
        );
      const result = await outputChequeWriter({ data: { ...payload, action } });
      if (result.pdf) {
        download(
          `Cheque-${values.number.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`,
          Uint8Array.from(atob(result.pdf), (c) => c.charCodeAt(0)),
          "application/pdf",
        );
        setNotice("Cheque PDF downloaded. No payment, journal or PDC entry was saved.");
      } else if (result.cancelled) setNotice("Print cancelled. No accounting entry was saved.");
      else if (!result.ok)
        throw new Error(result.message || "The printer did not accept this cheque.");
      else setNotice("Cheque sent to the printer. No payment, journal or PDC entry was saved.");
    });
  }
  /** Prints a sample on plain paper with the cheque outline, so it can be held against a real cheque leaf. */
  async function testPrint() {
    if (!payload || !canPrint || busy) return;
    await act(async () => {
      const sample = {
        ...values,
        payee: lang === "ar" ? "اسم المستفيد للتجربة" : "TEST PRINT - SAMPLE PAYEE",
        amount: "1234.56",
        wording: null,
        blankDate: false,
        date: localDate(),
      };
      const result = await outputChequeWriter({
        data: { ...payload, values: sample, outline: true, action: "direct" },
      });
      if (result.cancelled) setNotice("Test print cancelled.");
      else if (!result.ok)
        throw new Error(result.message || "The printer did not accept the test sheet.");
      else
        setNotice(
          "Test sheet sent to the printer. Put plain paper in, then hold it against a real cheque leaf to check the places. Nothing was saved.",
        );
    });
  }
  const outputRef = useRef<(a: "direct" | "dialog" | "pdf") => Promise<void>>(
    async () => undefined,
  );
  outputRef.current = output;
  const tabRef = useRef(tab);
  tabRef.current = tab;
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        e.key.toLowerCase() === "p" &&
        tabRef.current === "write" &&
        !document.querySelector('[role="dialog"]')
      ) {
        e.preventDefault();
        if (!e.repeat) void outputRef.current("direct"); // keys held down print once
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  // One save for everything of this bank account: layout, calibration, text, printer and photo, in one record.
  async function saveAll() {
    if (!config || !layout || !bank) return;
    await act(async () => {
      if (isNew && config.layouts[layout.id]) throw new Error("Choose a new layout ID.");
      const result = await saveChequeWriter({
        data: {
          kind: "all",
          revision: config.revision,
          bankId: bank.id,
          isNew,
          layout,
          calibration: liveCal,
        },
      });
      const stored = result.config.layouts[layout.id] || layout;
      const savedCal = result.config.banks[bank.id]?.calibration[layout.id] || liveCal;
      setConfig(result.config);
      setLayoutId(layout.id);
      setLayout(structuredClone(stored));
      setCal(structuredClone(savedCal));
      setIsNew(false);
      setBase(settingsSnap(stored, savedCal, layout.id));
      setLocked(true);
      setNotice(
        `All layout settings saved for ${bank.name} (${stored.display_name || stored.id}): measurements, photo, offsets, text, printer and tray are stored together in the bank layout file. The layout is locked again.`,
      );
    });
  }
  async function importLayouts(file?: File) {
    if (!file || !config) return;
    await act(async () => {
      if (file.size > 20 * 1024 * 1024) throw new Error("Choose a layout JSON under 20 MB.");
      let data = JSON.parse((await file.text()).replace(/^\uFEFF/, ""));
      if (data.format === "sjmr-bank-layouts") {
        if (data.version !== 1) throw new Error("Unsupported layout version.");
        data = data.layouts;
      }
      if (data.id && data.fields) data = { [data.id]: data };
      const result = await saveChequeWriter({
        data: {
          kind: "layouts",
          revision: config.revision,
          layouts: data,
          replace: importMode === "replace",
        },
      });
      setConfig(result.config);
      setNotice("Layouts imported. Select a saved layout to use its measurements.");
    });
  }
  function exportLayouts(all: boolean) {
    if (!config || !layout) return;
    download(
      all ? "SJMR-Bank-Layouts.json" : `SJMR-${layout.id}.json`,
      JSON.stringify(
        {
          format: "sjmr-bank-layouts",
          version: 1,
          layouts: all ? config.layouts : { [layout.id]: layout },
        },
        null,
        2,
      ),
      "application/json",
    );
  }
  async function photo(file?: File) {
    if (!file || !layout) return;
    await act(async () => {
      if (file.size > 10 * 1024 * 1024 || !["image/png", "image/jpeg"].includes(file.type))
        throw new Error("Choose a PNG/JPEG under 10 MB.");
      const data = await photoToPng(file);
      const result = await chequeWriterImage({ data: { data } });
      setLayout((old) => (old ? { ...old, background_image: result.background } : old));
      setNotice("Alignment photo loaded. Save layout to retain it. The photo is never printed.");
    });
  }
  function pointerDown(e: PointerEvent<SVGSVGElement>) {
    if (!preview || busy || previewBusy || locked) return;
    const box = e.currentTarget.getBoundingClientRect();
    const field = (e.target as SVGElement).getAttribute("data-field");
    // One field per drag: the one under the pointer. Empty space moves all the writing.
    const keys = field ? existingKeys(layout, dragKeys(field, e.shiftKey)) : null;
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      w: box.width,
      h: box.height,
      cal: structuredClone(cal),
      key: keys ? keys.join(",") : "all",
    };
    setDragging(
      field ? dragLabel(field, e.shiftKey, !!preview.hitRegions.mmM1) : "all the writing",
    );
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  function pointerMove(e: PointerEvent<SVGSVGElement>) {
    const start = drag.current;
    if (!start) {
      if (locked) return;
      const field = (e.target as SVGElement).getAttribute?.("data-field") || "";
      setHover((old) =>
        old?.key === field && old.single === e.shiftKey
          ? old
          : field
            ? { key: field, single: e.shiftKey }
            : null,
      );
      return;
    }
    if (!preview) return;
    const dx = ((e.clientX - start.x) / start.w) * preview.widthMm,
      dy = ((e.clientY - start.y) / start.h) * preview.heightMm;
    setCal(
      start.key === "all"
        ? {
            ...start.cal,
            x: Math.round((start.cal.x + dx) * 1000) / 1000,
            y: Math.round((start.cal.y + dy) * 1000) / 1000,
          }
        : moveFields(start.cal, start.key.split(","), dx, dy),
    );
  }
  function pointerEnd() {
    drag.current = null;
    setDragging("");
  }
  if (desk.isPending) return <Card>Loading cheque designs…</Card>;
  if (desk.error)
    return (
      <Alert tone="danger">
        {message(desk.error)}{" "}
        <Button variant="secondary" onClick={() => void desk.refetch()}>
          Reload
        </Button>
      </Alert>
    );
  if (!can("chequePrint", "view"))
    return <Alert tone="danger">Cheque Printing access is required.</Alert>;
  const trays = printers.data?.printers.find((p) => p.name === cal.printer)?.trays || [];
  const textInput = (
    key:
      | "payee_prefix"
      | "payee_suffix"
      | "amount_prefix"
      | "amount_suffix"
      | "words_prefix"
      | "words_suffix",
    label: string,
  ) => (
    <Field label={label}>
      <Input
        aria-label={label}
        maxLength={80}
        value={cal.text[key]}
        onChange={(e) => setCalibration("text", { ...cal.text, [key]: e.target.value })}
      />
    </Field>
  );
  const outputDisabled = !payload || !canPrint || previewBusy || !!previewError;
  const warnings: string[] = [];
  {
    const amount = Number(values.amount.replaceAll(",", ""));
    if (amount >= 1_000_000)
      warnings.push(
        `Large amount: ${desk.data?.currency || ""} ${amount.toLocaleString("en-US")}. Check it before printing.`,
      );
    if (!values.blankDate && values.date) {
      const days = Math.round((Date.parse(values.date) - Date.parse(localDate())) / 86400000);
      if (days > 183) warnings.push("The cheque date is more than 6 months ahead.");
      if (days < -183)
        warnings.push(
          "The cheque date is more than 6 months ago. Banks may refuse an old (stale) cheque.",
        );
    }
    if (
      cal.printer &&
      printers.data?.printers.length &&
      !printers.data.printers.some((p) => p.name === cal.printer)
    )
      warnings.push(
        `The printer saved for this bank ("${cal.printer}") is not on this PC. Choose a printer before printing.`,
      );
  }
  const fitHeight = wide ? "calc(100vh - 19rem)" : "34vh";
  const layoutBar = (
    <div
      className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-sunken px-3 py-2"
      role="group"
      aria-label="Layout settings"
    >
      <span className="mr-auto text-sm">
        <span className="font-semibold">
          {locked
            ? "Layout locked"
            : dirty
              ? "Layout unlocked · unsaved changes"
              : "Layout unlocked"}
        </span>
        <span className="block text-xs text-muted">
          {locked
            ? "Offsets, text, printer, photo and bank layouts are protected."
            : "Change what you need, then press Save all layout settings."}
        </span>
      </span>
      {locked ? (
        <Button
          variant="secondary"
          disabled={!canEdit || !bank || !layout}
          title={
            canEdit
              ? "Allow changes to the layout settings"
              : "Cheque Printing edit access is required"
          }
          onClick={unlockLayout}
        >
          Unlock layout
        </Button>
      ) : (
        <>
          <Button
            disabled={!canEdit || !bank || !layout || !dirty || busy}
            onClick={() => void saveAll()}
          >
            Save all layout settings
          </Button>
          <Button variant="secondary" disabled={busy} onClick={lockLayout}>
            {dirty ? "Discard and lock" : "Lock layout"}
          </Button>
        </>
      )}
    </div>
  );
  const outputBar = (
    <div className="space-y-2">
      {warnings.map((w) => (
        <Alert key={w} tone="warn">
          {w}
        </Alert>
      ))}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={outputDisabled || busy}
          title="Prints a sample with the cheque outline on plain paper"
          onClick={() => void testPrint()}
        >
          Test print
        </Button>
        <Button disabled={outputDisabled} title="Ctrl+P" onClick={() => void output("direct")}>
          Print directly
        </Button>
        <Button variant="secondary" disabled={outputDisabled} onClick={() => void output("dialog")}>
          Windows Print dialog
        </Button>
        <Button variant="secondary" disabled={outputDisabled} onClick={() => void output("pdf")}>
          Cheque PDF
        </Button>
      </div>
    </div>
  );
  return (
    <div className="space-y-3 min-w-0">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="font-display text-2xl font-semibold">Write &amp; Print Cheque</h1>
          <p className="text-sm text-muted">
            Design and print only. Printing does not save a payment, journal or post-dated cheque.
          </p>
        </div>
        <TabBar
          tabs={[
            { id: "write", label: "Write cheque" },
            { id: "template", label: "Template printer" },
          ]}
          value={tab}
          onChange={(id) => {
            setTab(id);
            if (id === "template") setTemplateSeen(true);
          }}
        />
      </div>
      {tab === "write" && payment.error && <Alert tone="danger">{message(payment.error)}</Alert>}
      {tab === "write" && error && <Alert tone="danger">{error}</Alert>}
      {tab === "write" && notice && <Alert tone="success">{notice}</Alert>}
      {tab === "write" && !bank && (
        <Alert tone="warn">Add a bank account in Accounting before writing a cheque.</Alert>
      )}
      <fieldset disabled={busy} hidden={tab !== "write"} className="m-0 min-w-0 border-0 p-0">
        <div className="cw-compact grid gap-3 lg:grid-cols-[minmax(19rem,27rem)_minmax(0,1fr)]">
          <div className="order-2 min-w-0 space-y-2 lg:order-1" key={groupsKey}>
            {!wide && <Card className="min-w-0 space-y-2">{outputBar}</Card>}
            <GroupsBar ids={GROUP_IDS} onChange={() => setGroupsKey((n) => n + 1)} />
            <Group
              id="cw-cheque"
              title="Cheque"
              summary={bank ? `${bank.name} · ${values.number}` : undefined}
            >
              <Field label="Bank account">
                <SearchSelect
                  items={desk.data?.banks || []}
                  value={bankId}
                  getLabel={(row) => row.name}
                  getCode={(row) => row.code}
                  getHint={(row) => row.bankNo}
                  onChange={(id) => guard(() => selectBank(id))}
                />
              </Field>
              <fieldset disabled={locked} className="m-0 min-w-0 border-0 p-0">
                <Field label={locked ? "Bank layout (locked)" : "Bank layout"}>
                  <SearchSelect
                    items={Object.values(config?.layouts || {})}
                    value={layoutId}
                    getLabel={(row) => row.display_name || row.id}
                    getCode={(row) => row.id}
                    onChange={(id) => guard(() => selectLayout(id))}
                  />
                </Field>
              </fieldset>
              <div className="grid grid-cols-2 gap-2">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                  <Field label="Cheque number">
                    <Input
                      aria-label="Cheque number"
                      value={values.number}
                      onChange={(e) => setValue("number", e.target.value)}
                    />
                  </Field>
                  <Button
                    variant="secondary"
                    className="mt-5 self-start"
                    onClick={() => {
                      try {
                        setValue("number", nextChequeNumber(values.number));
                      } catch (reason) {
                        setError(message(reason));
                      }
                    }}
                  >
                    +1
                  </Button>
                </div>
                <div className="space-y-1">
                  <Field label="Date">
                    <Input
                      aria-label="Cheque date"
                      type="date"
                      disabled={values.blankDate}
                      value={values.date}
                      onChange={(e) => setValue("date", e.target.value)}
                    />
                  </Field>
                  <Tick
                    label="Blank date"
                    value={values.blankDate}
                    onChange={(v) => setValue("blankDate", v)}
                  />
                </div>
              </div>
            </Group>
            <Group id="cw-payee" title="Payee" summary={values.payee || undefined}>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Payee source">
                  <Select
                    aria-label="Payee source"
                    value={nameKind}
                    onChange={(e) => setNameKind(e.target.value)}
                  >
                    <option value="all">Customer or supplier</option>
                    <option value="customer">Customer</option>
                    <option value="supplier">Supplier</option>
                    <option value="typed">Typed name</option>
                    {!!config?.payees?.length && <option value="custom">Custom List</option>}
                  </Select>
                </Field>
                <Field label="Cheque language">
                  <Select
                    aria-label="Cheque language"
                    value={lang}
                    onChange={(e) => chooseLang(e.target.value as "en" | "ar")}
                  >
                    <option value="en">English</option>
                    <option value="ar">Arabic (العربية): payee and amount in words</option>
                  </Select>
                </Field>
              </div>
              <Field label="Payee name">
                {nameKind === "typed" ? (
                  <Input
                    aria-label="Payee name"
                    value={values.payee}
                    onChange={(e) => payeeChanged(e.target.value)}
                  />
                ) : nameKind === "custom" ? (
                  <SearchSelect
                    items={customItems}
                    value=""
                    displayValue={values.payee}
                    preserveTextUntilPick
                    autoAdvance={false}
                    getLabel={(row) => row.name}
                    onQueryChange={(v) => payeeChanged(v)}
                    onChange={(_id, row) => {
                      if (row) payeeChanged(row.name, true);
                    }}
                  />
                ) : (
                  <SearchSelect
                    items={names.data || []}
                    value=""
                    displayValue={values.payee}
                    preserveTextUntilPick
                    autoAdvance={false}
                    getLabel={(row) => row.name}
                    getCode={(row) => row.code}
                    getHint={(row) => row.hint}
                    singleLineHint
                    onQueryChange={(v) => payeeChanged(v)}
                    onSearch={setNameQuery}
                    searching={names.isFetching}
                    searchError={names.error ? message(names.error) : ""}
                    onChange={(_id, row) => {
                      if (row) payeeChanged(row.name, true);
                    }}
                  />
                )}
              </Field>
              {lang === "ar" && (
                <Field label="Payee name in Arabic">
                  <div className="flex gap-2">
                    <Input
                      aria-label="Payee name in Arabic"
                      dir="auto"
                      lang="ar"
                      maxLength={500}
                      placeholder="اكتب اسم المستفيد"
                      value={payeeAr}
                      onChange={(e) => setPayeeAr(e.target.value, values.payee)}
                    />
                    <Button
                      variant="secondary"
                      disabled={!values.payee.trim()}
                      title="Suggests an Arabic spelling of the name. Check it before printing."
                      onClick={() => setPayeeAr(suggestArabic(values.payee), values.payee)}
                    >
                      Suggest
                    </Button>
                  </div>
                  <span className="text-xs text-muted">
                    You can type Arabic directly. Suggest gives a first spelling of the name above:
                    always check it.
                  </span>
                </Field>
              )}
              <Tick
                label="Payee in capital letters"
                value={values.payeeCaps}
                onChange={(v) => setValue("payeeCaps", v)}
              />
            </Group>
            <Group
              id="cw-amount"
              title="Amount and words"
              summary={values.amount ? `${desk.data?.currency || ""} ${values.amount}` : undefined}
            >
              <div className="grid grid-cols-2 gap-2">
                <Field label={`Amount (${desk.data?.currency || ""})`}>
                  <Input
                    aria-label="Cheque amount"
                    inputMode="decimal"
                    value={values.amount}
                    onChange={(e) =>
                      setValues((old) => ({ ...old, amount: e.target.value, wording: null }))
                    }
                  />
                </Field>
                <Field label="Wording style">
                  <Select
                    aria-label="Wording style"
                    value={values.style}
                    onChange={(e) =>
                      setValues((old) => ({
                        ...old,
                        style: e.target.value as WriterValues["style"],
                        wording: null,
                      }))
                    }
                  >
                    <option value="spelled_fils">Spelled</option>
                    <option value="standard">75/100</option>
                    <option value="with_currency">Currency</option>
                    <option value="AR">Arabic</option>
                  </Select>
                </Field>
              </div>
              <Field label="Amount in words">
                <Textarea
                  aria-label="Amount in words"
                  value={values.wording ?? preview?.words ?? ""}
                  onChange={(e) => setValue("wording", e.target.value)}
                />
              </Field>
              <Button variant="ghost" onClick={() => setValue("wording", null)}>
                Automatic wording
              </Button>
            </Group>
            <Group
              id="cw-cross"
              title="Crossing and bearer"
              summary={values.crossed ? "crossed" : "not crossed"}
            >
              <div className="grid grid-cols-2 gap-2">
                <Tick
                  label="Crossed cheque"
                  value={values.crossed}
                  onChange={(v) => setValue("crossed", v)}
                />
                <Tick
                  label="Strike bearer"
                  value={values.noBearer}
                  onChange={(v) => setValue("noBearer", v)}
                />
              </div>
              <p className="text-xs text-muted">
                {locked
                  ? "These choices count for this cheque only. To keep them as the start choices of this bank account: Unlock layout, set them, then Save all layout settings."
                  : "Save all layout settings keeps these choices as the start choices of this bank account."}
              </p>
              <Field label="Security crossing">
                <Select
                  value={values.crossing}
                  onChange={(e) => setValue("crossing", Number(e.target.value))}
                >
                  <option value={1}>A/C PAYEE ONLY</option>
                  <option value={2}>NOT NEGOTIABLE</option>
                  <option value={3}>A/C PAYEE ONLY — NOT NEGOTIABLE</option>
                  <option value={4}>CROSS ONLY (two lines, no text)</option>
                </Select>
              </Field>
            </Group>
            <Group id="cw-move" title="Move the writing" locked={locked}>
              <p className="text-xs text-muted">
                Each piece of writing moves on its own (hold Shift to move one date box). Drag an
                empty area to move all writing. Zoom changes the whole cheque together.
              </p>
              <div className="grid gap-y-2" role="group" aria-label="Move with arrow buttons">
                <MoveRow
                  label="All writing"
                  aria="all"
                  onMove={(dx, dy) => setCal((old) => ({ ...old, x: old.x + dx, y: old.y + dy }))}
                />
                {MOVE_PARTS.filter((p) => p.id !== "bearer" || values.noBearer).map((p) => (
                  <MoveRow
                    key={p.id}
                    label={p.label}
                    aria={p.id}
                    onMove={(dx, dy) =>
                      setCal((old) => moveFields(old, existingKeys(layout, p.keys), dx, dy))
                    }
                    onReset={
                      p.id === "crossing" ? () => setCal((old) => resetCrossing(old)) : undefined
                    }
                    resetLabel="Reset crossing"
                  />
                ))}
              </div>
              <p className="text-xs text-muted">
                Each arrow moves 0.5 mm. Hold Shift to move 0.1 mm.
              </p>
              <Tick
                label="Guides follow text offsets"
                value={followGuides}
                onChange={setFollowGuides}
              />
            </Group>
            <Group id="cw-cal" title="Calibration" defaultOpen={false} locked={locked}>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ["width", "Width (mm)"],
                    ["height", "Height (mm)"],
                    ["font", "Font (pt)"],
                    ["scale", "Scale (%)"],
                    ["wrap", "Words line length"],
                    ["x", "Offset X (mm)"],
                    ["y", "Offset Y (mm)"],
                    ["spacing", "Line spacing (mm)"],
                    ["crossingShift", "Crossing shift (mm)"],
                  ] as const
                ).map(([key, label]) => (
                  <Field key={key} label={label}>
                    <Input
                      aria-label={label}
                      type="number"
                      step={key === "wrap" ? 1 : 0.1}
                      value={Number.isFinite(cal[key]) ? cal[key] : ""}
                      onChange={(e) => setCalibration(key, e.target.valueAsNumber)}
                    />
                  </Field>
                ))}
              </div>
              <Tick
                label="Lock the crossing lines together: the two lines and the A/C Payee text move as one piece and keep their shape"
                value={cal.crossingLock !== false}
                onChange={(on) => setCalibration("crossingLock", on)}
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  onClick={() =>
                    setCal((old) => ({
                      ...defaultCalibration(layoutId),
                      printer: old.printer,
                      tray: old.tray,
                      orientation: old.orientation,
                      feed: old.feed,
                      offsets: old.offsets,
                      text: old.text,
                    }))
                  }
                >
                  Zero offsets / defaults
                </Button>
              </div>
              <p className="text-xs text-muted">
                Original reset values: ADCB offsets 5 / 2 mm; other layouts 0 / 0 mm.
              </p>
            </Group>
            <Group id="cw-text" title="Text before and after" defaultOpen={false} locked={locked}>
              <div className="space-y-4">
                <div className="space-y-3">
                  <h3 className="text-sm font-medium">Payee</h3>
                  <div className="grid grid-cols-2 gap-3">
                    {textInput("payee_prefix", "Payee prefix")}
                    {textInput("payee_suffix", "Payee suffix")}
                  </div>
                  <Field label="Long payee">
                    <Select
                      aria-label="Long payee"
                      value={cal.text.long_payee}
                      onChange={(e) =>
                        setCalibration("text", {
                          ...cal.text,
                          long_payee: e.target.value as Calibration["text"]["long_payee"],
                        })
                      }
                    >
                      <option value="keep">Keep existing font size</option>
                      <option value="wrap">Wrap Payee in 2 Lines</option>
                      <option value="shrink">Reduce Payee Font Size</option>
                    </Select>
                  </Field>
                </div>
                <div className="space-y-3">
                  <h3 className="text-sm font-medium">Amount</h3>
                  <div className="grid grid-cols-2 gap-3">
                    {textInput("amount_prefix", "Amount prefix")}
                    {textInput("amount_suffix", "Amount suffix")}
                  </div>
                  <Tick
                    label="Do not print trailing zeros when amount has no fractional part"
                    value={cal.text.no_trailing_zeros}
                    onChange={(v) => setCalibration("text", { ...cal.text, no_trailing_zeros: v })}
                  />
                </div>
                <div className="space-y-3">
                  <h3 className="text-sm font-medium">Amount wording</h3>
                  <div className="grid grid-cols-2 gap-3">
                    {textInput("words_prefix", "Wording prefix")}
                    {textInput("words_suffix", "Wording suffix")}
                  </div>
                  <Tick
                    label="Print wording in capital letters"
                    value={cal.text.words_caps}
                    onChange={(v) => setCalibration("text", { ...cal.text, words_caps: v })}
                  />
                </div>
              </div>
            </Group>
            <Group
              id="cw-printer"
              title="Printer and paper feed"
              locked={locked}
              summary={cal.printer || "Windows default"}
            >
              {(printers.error || (printers.data?.note && !printers.data.printers.length)) && (
                <Alert tone="warn">
                  {printers.error ? message(printers.error) : printers.data?.note}{" "}
                  <Button variant="secondary" onClick={() => void printers.refetch()}>
                    Refresh printers
                  </Button>
                </Alert>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Field label="Printer">
                  <Select
                    aria-label="Printer"
                    value={cal.printer}
                    onChange={(e) => {
                      const p = printers.data?.printers.find((p) => p.name === e.target.value);
                      setCal((old) => ({
                        ...old,
                        printer: e.target.value,
                        tray: p?.default_tray || p?.trays?.[0]?.name || old.tray,
                      }));
                    }}
                  >
                    <option value="">Windows default printer</option>
                    {printers.data?.printers.map((p) => (
                      <option key={p.name}>{p.name}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Paper tray">
                  <Select
                    aria-label="Paper tray"
                    value={cal.tray}
                    onChange={(e) => setCalibration("tray", e.target.value)}
                  >
                    {!trays.some((t) => t.name === cal.tray) && <option>{cal.tray}</option>}
                    {trays.map((t) => (
                      <option key={t.name}>{t.name}</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Orientation">
                  <Select
                    value={cal.orientation}
                    onChange={(e) =>
                      setCalibration("orientation", e.target.value as Calibration["orientation"])
                    }
                  >
                    <option>Landscape</option>
                    <option>Portrait</option>
                  </Select>
                </Field>
                <Field label="Feed mode">
                  <Select
                    aria-label="Feed mode"
                    value={cal.feed}
                    onChange={(e) => setCalibration("feed", e.target.value as Calibration["feed"])}
                  >
                    <option value="cheque_only">Cropped Cheque Leaf (Digital PDF)</option>
                    <option value="a4_center_tray">Center Feed (MP Tray)</option>
                    <option value="a4_left_center_tray">Left-Center Feed Tray</option>
                    <option value="a4_edge_tray">Top/Edge Feed Tray</option>
                  </Select>
                </Field>
              </div>
              <p className="text-xs text-muted">
                Direct printing uses Cheque Printer’s original Windows engine and feed mapping.
                Cheque PDF contains the cropped leaf. No background photo is printed.
              </p>
            </Group>
            <Group id="cw-photo" title="Alignment photo" defaultOpen={false} locked={locked}>
              <Field label="Blank cheque photo — alignment only">
                <Input
                  aria-label="Blank cheque photo"
                  type="file"
                  accept="image/png,image/jpeg"
                  disabled={!canEdit}
                  onChange={(e) => {
                    void photo(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </Field>
              <Button
                variant="secondary"
                disabled={!canEdit || !layout?.background_image}
                onClick={() =>
                  setLayout((old) => {
                    if (!old) return old;
                    const copy = { ...old };
                    delete copy.background_image;
                    return copy;
                  })
                }
              >
                Remove photo
              </Button>
              <p className="text-xs text-muted">
                Photo is never included in PDFs or printer jobs. Crop it to the cheque edges first.
              </p>
            </Group>
            <Group
              id="cw-library"
              title={`Bank layouts · ${Object.keys(config?.layouts || {}).length}`}
              defaultOpen={false}
              locked={locked}
            >
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  disabled={!canEdit || !can("chequePrint", "add") || !layout}
                  onClick={() => {
                    if (!layout) return;
                    setLayout({
                      ...structuredClone(layout),
                      id: `CUSTOM_${Date.now()}`,
                      display_name: `${layout.display_name || layout.id} copy`,
                    });
                    setIsNew(true);
                  }}
                >
                  Create new layout
                </Button>
                <Button
                  variant="danger"
                  disabled={!can("chequePrint", "delete") || isNew || !layout}
                  onClick={() => setDeleteId(layout?.id || "")}
                >
                  Delete layout
                </Button>
                {advanced && (
                  <>
                    <Button
                      variant="secondary"
                      disabled={!layout}
                      onClick={() => exportLayouts(false)}
                    >
                      Export selected
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={!config}
                      onClick={() => exportLayouts(true)}
                    >
                      Export all
                    </Button>
                  </>
                )}
              </div>
              {layout && (
                <>
                  <div className="grid gap-2">
                    {(advanced || isNew) && (
                      <Field label="Layout ID">
                        <Input
                          aria-label="Layout ID"
                          disabled={!isNew || !canEdit}
                          value={layout.id}
                          onChange={(e) => setLayout({ ...layout, id: e.target.value })}
                        />
                      </Field>
                    )}
                    <Field label="Bank / layout name">
                      <Input
                        aria-label="Bank / layout name"
                        disabled={!canEdit}
                        value={layout.display_name || layout.id}
                        onChange={(e) => setLayout({ ...layout, display_name: e.target.value })}
                      />
                    </Field>
                  </div>
                  {advanced && (
                    <>
                      <Field label="Edit layout field">
                        <Select
                          aria-label="Edit layout field"
                          value={field}
                          onChange={(e) => setField(e.target.value)}
                        >
                          {Object.keys(layout.fields).map((key) => (
                            <option key={key} value={key}>
                              {chequeFieldLabel(key)}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <div className="grid grid-cols-2 gap-2">
                        {(
                          [
                            ["left_mm", "Left (mm)"],
                            ["top_mm", "Top (mm)"],
                            ["width_mm", "Field width (mm)"],
                            ["height_mm", "Field height (mm)"],
                          ] as const
                        ).map(([key, label]) => (
                          <Field key={key} label={label}>
                            <Input
                              aria-label={label}
                              type="number"
                              step={0.1}
                              disabled={!canEdit || !layout.fields[field]}
                              value={Number(layout.fields[field]?.[key] || 0)}
                              onChange={(e) =>
                                setLayout({
                                  ...layout,
                                  fields: {
                                    ...layout.fields,
                                    [field]: {
                                      ...layout.fields[field],
                                      [key]: e.target.valueAsNumber,
                                    },
                                  },
                                })
                              }
                            />
                          </Field>
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}
              {advanced && (
                <div className="grid gap-2">
                  <Field label="Import existing IDs">
                    <Select
                      aria-label="Import existing IDs"
                      value={importMode}
                      onChange={(e) => setImportMode(e.target.value)}
                    >
                      <option value="skip">Skip existing layouts</option>
                      <option value="replace">Replace matching layouts</option>
                    </Select>
                  </Field>
                  <Field label="Import bank layouts JSON">
                    <Input
                      aria-label="Import bank layouts JSON"
                      type="file"
                      accept="application/json,.json"
                      disabled={!canEdit}
                      onChange={(e) => {
                        void importLayouts(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                  </Field>
                </div>
              )}
            </Group>
          </div>
          <div className="order-1 min-w-0 self-start sticky top-0 z-10 lg:top-2 lg:order-2">
            <Card className="min-w-0 space-y-2">
              <div className="flex flex-wrap justify-between gap-2">
                <h2 className="font-semibold">Cheque preview</h2>
                <span className="text-xs text-muted" aria-live="polite">
                  {previewBusy
                    ? "Updating…"
                    : locked
                      ? "Layout locked. Press Unlock layout (under the cheque) to move the writing."
                      : dragging
                        ? `Moving: ${dragging}`
                        : hover
                          ? `Drag to move: ${dragLabel(hover.key, hover.single, !!preview?.hitRegions.mmM1)}${/^mm[DMY]\d$/.test(hover.key) && !hover.single ? " (hold Shift for one box)" : ""}`
                          : "Drag any writing to move just that field. Drag an empty place to move all the writing."}
                </span>
              </div>
              {previewError && <Alert tone="danger">{previewError}</Alert>}
              {preview ? (
                <div
                  className="relative mx-auto w-full overflow-hidden rounded-md border border-border bg-sunken"
                  style={{
                    aspectRatio: `${preview.widthMm}/${preview.heightMm}`,
                    maxWidth: `calc((${fitHeight}) * ${preview.widthMm / preview.heightMm})`,
                  }}
                >
                  <img
                    alt="Cheque PDF preview"
                    className="block w-full h-full"
                    draggable={false}
                    src={`data:image/png;base64,${preview.png}`}
                  />
                  <svg
                    role="img"
                    aria-label="Drag cheque writing or individual fields"
                    className="absolute inset-0 w-full h-full"
                    viewBox={`0 0 ${preview.widthMm} ${preview.heightMm}`}
                    style={{ touchAction: "none", cursor: locked ? "default" : "move" }}
                    onPointerDown={pointerDown}
                    onPointerMove={pointerMove}
                    onPointerUp={pointerEnd}
                    onPointerCancel={pointerEnd}
                    onPointerLeave={() => !drag.current && setHover(null)}
                  >
                    {(locked ? [] : Object.entries(preview.hitRegions)).map(([key, b]) => (
                      <rect
                        key={key}
                        className="cw-hit"
                        data-field={key}
                        x={b[0] - 1}
                        y={b[1] - 1}
                        width={Math.max(2, b[2] - b[0] + 2)}
                        height={Math.max(2, b[3] - b[1] + 2)}
                        fill="transparent"
                      >
                        <title>{`Move: ${dragLabel(key, false, !!preview.hitRegions.mmM1)}`}</title>
                      </rect>
                    ))}
                  </svg>
                </div>
              ) : (
                <p className="p-6 text-muted">Select a bank account to preview the cheque.</p>
              )}
              {!!preview?.outside.length && (
                <Alert tone="warn">
                  Writing extends beyond its available space: {preview.outside.join(", ")}. Adjust
                  before printing.
                </Alert>
              )}
              {layoutBar}
              {wide && outputBar}
            </Card>
          </div>
        </div>
      </fieldset>
      {templateSeen && (
        <div hidden={tab !== "template"}>
          <TemplatePrinter />
        </div>
      )}
      {pending && (
        <FormDialog
          title="Unsaved layout settings"
          onClose={() => setPending(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => setPending(null)}>
                Keep editing
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  const next = pending;
                  setPending(null);
                  next.run();
                }}
              >
                Discard changes
              </Button>
            </>
          }
        >
          <p>You changed layout settings that are not saved. Discard these changes?</p>
        </FormDialog>
      )}
      {deleteId && (
        <FormDialog
          title="Delete bank layout"
          busy={busy}
          onClose={() => setDeleteId("")}
          footer={
            <>
              <Button variant="secondary" disabled={busy} onClick={() => setDeleteId("")}>
                Cancel
              </Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    if (!config) return;
                    const result = await saveChequeWriter({
                      data: { kind: "delete", revision: config.revision, id: deleteId },
                    });
                    setConfig(result.config);
                    setDeleteId("");
                    selectLayout(Object.keys(result.config.layouts)[0], result.config);
                    setNotice("Unused layout deleted.");
                  })
                }
              >
                Delete layout
              </Button>
            </>
          }
        >
          <p>
            Delete {config?.layouts[deleteId]?.display_name || deleteId}? An assigned layout cannot
            be deleted.
          </p>
        </FormDialog>
      )}
    </div>
  );
}

/** One row of four arrow buttons: moves a part of the cheque left, up, down or right (Shift = a finer step). */
function MoveRow({
  label,
  aria,
  onMove,
  onReset,
  resetLabel,
}: {
  label: string;
  aria: string;
  onMove: (dx: number, dy: number) => void;
  onReset?: () => void;
  resetLabel?: string;
}) {
  const arrows = [
    ["←", "left", -1, 0],
    ["↑", "up", 0, -1],
    ["↓", "down", 0, 1],
    ["→", "right", 1, 0],
  ] as const;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <span className="w-40 shrink-0 text-sm font-medium">{label}</span>
      {arrows.map(([mark, word, dx, dy]) => (
        <Button
          key={word}
          variant="secondary"
          aria-label={`Move ${aria} ${word}`}
          title={`${label}: ${word}`}
          onClick={(e) => {
            const step = e.shiftKey ? 0.1 : 0.5;
            onMove(dx * step, dy * step);
          }}
        >
          {mark}
        </Button>
      ))}
      {onReset && (
        <Button
          variant="secondary"
          aria-label={resetLabel}
          title="Put it back where the layout has it"
          onClick={onReset}
        >
          Reset
        </Button>
      )}
    </div>
  );
}
