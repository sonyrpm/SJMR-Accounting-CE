import { FileDown, Pencil, Printer, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { RowMenu, type RowMenuItem } from "@/components/row-menu";
import { PrintAtOfficeButton } from "@/components/print-at-office";
import { useIsPhone } from "@/components/phone-list";
import { generateDocumentPdf } from "@/lib/pdf-service";
import { openPrintPreview } from "@/lib/print-preview";
import { registerDocumentActions } from "@/lib/shortcuts";
import { hasUnsaved } from "@/lib/unsaved";
import { useApp } from "@/lib/use-app";
import { deleteButtonsHidden } from "@/lib/delete-visibility";

export const rowActionClass =
  "inline-flex min-h-9 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-border bg-surface px-2.5 text-xs font-semibold text-fg hover:bg-sunken disabled:opacity-50";

const pill = rowActionClass;

export function RowActions({
  printKind,
  id,
  editHref,
  onDelete,
  canEdit,
  canDelete,
  pdfNo,
  pdfName,
  bindShortcuts,
  asMenu,
  menuLabel,
  extras,
  disabled = false,
  explainUnsaved = false,
}: {
  printKind: string;
  id: string;
  editHref?: string;
  onDelete?: () => void | Promise<void>;
  canEdit?: boolean;
  canDelete?: boolean;
  pdfNo?: string;
  pdfName?: string;
  /** Only the open document, never a list row. */
  bindShortcuts?: boolean;
  /** List rows use the three-dot menu. Document forms keep buttons. */
  asMenu?: boolean;
  menuLabel?: string;
  extras?: Array<RowMenuItem | null | false | undefined>;
  disabled?: boolean;
  /** Print and PDF stay on the last saved voucher and say so when the form is dirty. */
  explainUnsaved?: boolean;
}) {
  const { can, settings, staff } = useApp();
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState("");
  const [unsavedNote, setUnsavedNote] = useState("");
  // Fix 322: on a phone the list row has no Print at office pill; it is an item of the three-dot menu.
  const phone = useIsPhone();
  const officeRef = useRef<{ start: () => void } | null>(null);
  const [officeOk, setOfficeOk] = useState(false);
  const showDelete = Boolean(onDelete) && canDelete !== false && can("hiSec", "delete") && !deleteButtonsHidden(settings, staff?.role);
  /** A refused delete always shows its reason next to the row. */
  const runDelete = () => {
    if (!onDelete) return;
    setPdfError("");
    void Promise.resolve()
      .then(() => onDelete())
      .catch((err: unknown) => setPdfError(err instanceof Error ? err.message : "Could not delete"));
  };
  const noteSavedCopy = () => {
    if (explainUnsaved && hasUnsaved()) {
      setUnsavedNote("Print and PDF use the last saved voucher. Save these edits before they are included.");
      return;
    }
    setUnsavedNote("");
  };
  const openSaved = () => {
    if (disabled || !id) return;
    noteSavedCopy();
    try {
      openPrintPreview(printKind, id);
    } catch (err) {
      setPdfError(err instanceof Error ? err.message : "Could not open print preview");
    }
  };
  useEffect(() => {
    if (!bindShortcuts || !id) return;
    return registerDocumentActions({
      print: () => openSaved(),
      delete: showDelete && onDelete ? () => runDelete() : undefined,
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- shortcuts are bound again only when these inputs change
  }, [bindShortcuts, id, printKind, showDelete, onDelete, disabled, explainUnsaved]);

  const makePdf = () => {
    if (pdfBusy || disabled || !id) return;
    noteSavedCopy();
    setPdfBusy(true);
    setPdfError("");
    void generateDocumentPdf({
      kind: printKind,
      id,
      docNo: pdfNo || id,
      partyName: pdfName || "",
      open: true,
    }).then((res) => {
      if (!res.ok) setPdfError(res.error || "Could not create PDF");
    }).catch((err: unknown) => {
      setPdfError(err instanceof Error ? err.message : "Could not create PDF");
    }).finally(() => setPdfBusy(false));
  };

  if (asMenu) {
    const items: Array<RowMenuItem | null | false | undefined> = [
      ...(extras || []),
      {
        key: "print",
        label: "Print",
        onSelect: () => openSaved(),
      },
      phone && officeOk
        ? { key: "office", label: "Print at office", disabled, onSelect: () => officeRef.current?.start() }
        : null,
      {
        key: "pdf",
        label: pdfBusy ? "PDF…" : "PDF",
        disabled: pdfBusy || disabled,
        onSelect: makePdf,
      },
      editHref && canEdit !== false
        ? { key: "edit", label: "Edit", href: editHref }
        : null,
      showDelete
        ? { key: "delete", label: "Delete", destructive: true, onSelect: () => runDelete() }
        : null,
    ];
    return (
      <div className="inline-flex flex-row flex-nowrap items-center justify-end gap-1">
        <PrintAtOfficeButton kind={printKind} id={id} docNo={pdfNo || id} disabled={disabled} startCompact menuMode={phone} controlRef={officeRef} onAvailable={setOfficeOk} />
        <RowMenu label={menuLabel || `Actions for ${pdfNo || id}`} items={items} />
        {pdfError ? <span className="sjmr-list-act-note max-w-[8rem] truncate text-[11px] text-danger" title={pdfError}>{pdfError}</span> : null}
        {unsavedNote ? <span className="sjmr-list-act-note max-w-[8rem] truncate text-[11px] text-muted" title={unsavedNote}>{unsavedNote}</span> : null}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-end gap-1">
      <button
        type="button"
        className={pill}
        title="Print preview inside this window"
        disabled={disabled}
        onClick={openSaved}
      >
        <Printer className="h-3.5 w-3.5" /> Print
      </button>
      <PrintAtOfficeButton kind={printKind} id={id} docNo={pdfNo || id} disabled={disabled} />
      <button
        type="button"
        className={pill}
        title="Save PDF and open in the default viewer"
        disabled={pdfBusy || disabled}
        onClick={makePdf}
      >
        <FileDown className="h-3.5 w-3.5" /> {pdfBusy ? "PDF…" : "PDF"}
      </button>
      {editHref && canEdit !== false ? (
        <a href={editHref} className={pill} title="Edit">
          <Pencil className="h-3.5 w-3.5" /> Edit
        </a>
      ) : null}
      {showDelete ? (
        <button type="button" className={`${pill} text-danger hover:border-danger/40`} title="Delete" onClick={runDelete}>
          <Trash2 className="h-3.5 w-3.5" /> Delete
        </button>
      ) : null}
      {pdfError ? (
        <span className="basis-full text-right text-[11px] text-danger">
          {pdfError}{" "}
          <button type="button" className="underline" onClick={makePdf}>Retry</button>
        </span>
      ) : null}
      {unsavedNote ? <span className="basis-full text-right text-[11px] text-muted">{unsavedNote}</span> : null}
    </div>
  );
}
