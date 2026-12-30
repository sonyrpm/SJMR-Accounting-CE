import { Button, Input, Select, Textarea } from "@/components/ui";
import { ImageUpload } from "@/components/image-upload";
import type { VoucherLayoutKind } from "@/lib/doc-layouts";
import { VOUCHER_COLUMNS, VOUCHER_FIELDS, standardVoucherDescription, voucherColumnsForDesign, voucherDescriptionPlaceholders, voucherExtraFieldOn, voucherFieldOn, voucherWithLook, type VoucherColumn, type VoucherDesign, type VoucherFieldFallback } from "@/lib/voucher-design";

export function VoucherDesignFields({ kind, design, minimal, disabled, fallback, onChange, onMinimalChange }: {
  kind: VoucherLayoutKind;
  design: VoucherDesign;
  minimal: boolean;
  disabled: boolean;
  /** Fix 677: the invoice print switches the voucher print falls back to, so an unset tick shows what really prints. */
  fallback: VoucherFieldFallback;
  onChange: (design: VoucherDesign) => void;
  onMinimalChange: (minimal: boolean) => void;
}) {
  const partyName = kind === "receipt" ? "Customer" : "Supplier";
  const columns = voucherColumnsForDesign(design);
  const move = (col: VoucherColumn, step: number) => {
    const next = [...columns];
    const index = next.indexOf(col);
    [next[index], next[index + step]] = [next[index + step], next[index]];
    onChange({ ...design, columns: next });
  };
  return (
    <fieldset disabled={disabled} className="space-y-4">
      <section className="space-y-3" aria-label="Layout">
        <h3 className="text-sm font-semibold">Layout</h3>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" aria-label="Professional look" checked={design.professional === true}
            onChange={(e) => onChange(voucherWithLook(design, e.target.checked))} />
          <span>Professional look<span className="block text-xs text-muted">Highlights the amount, payment details and amount in words.</span></span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" aria-label="Minimal Classic" checked={minimal} onChange={(e) => onMinimalChange(e.target.checked)} />
          <span>Minimal Classic<span className="block text-xs text-muted">Hides invoice and bill allocations and balance totals.</span></span>
        </label>
      </section>
      <section className="space-y-3 border-t border-border pt-4" aria-label="Fields and balances">
        <h3 className="text-sm font-semibold">Fields and balances</h3>
        <div className="grid gap-2 text-sm">
          {([
            ["showTaxIds", "Company and party tax IDs"],
            ["showPreparedBy", "Prepared by"],
            ...(!design.enabled ? [["showInvoiceBalance", kind === "receipt" ? "Invoice Balance column" : "Bill balance column"]] as const : []),
          ] as const).map(([key, label]) => (
            <label key={key} className="flex gap-2">
              <input type="checkbox" checked={voucherExtraFieldOn(design, key)}
                onChange={(e) => onChange({ ...design, [key]: e.target.checked })} />
              {label}
            </label>
          ))}
        </div>
        <p className="text-xs text-muted">
          Invoice Balance shows the saved balance after this voucher was applied. On older vouchers without a saved balance, Current shows the latest available balance. Customer and supplier balances use saved posting amounts.
        </p>
        <label className="flex gap-2 text-sm font-medium">
          <input type="checkbox" checked={design.enabled === true} onChange={(e) => onChange({ ...design, enabled: e.target.checked })} />
          Customize fields and allocation columns
        </label>
        {design.enabled && (
          <>
            <details>
              <summary className="cursor-pointer font-medium">Fields and totals</summary>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                {VOUCHER_FIELDS.map(([key, title]) => (
                  <label key={key} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={voucherFieldOn(design.fields, key, fallback)}
                      onChange={(e) => onChange({ ...design, fields: { ...design.fields, [key]: e.target.checked } })} />
                    {key === "partyBalance" ? `${partyName} balance after posting` : key === "partyBefore" ? `${partyName} balance before posting` : title}
                  </label>
                ))}
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={design.hideZero === true} onChange={(e) => onChange({ ...design, hideZero: e.target.checked })} />
                  Hide zero allocation totals
                </label>
              </div>
            </details>
            <details>
              <summary className="cursor-pointer font-medium">Invoice or bill columns</summary>
              <div className="mt-2 space-y-2">
                {[...columns, ...VOUCHER_COLUMNS.map(([key]) => key).filter(key => !columns.includes(key))].map((col) => {
                  const name = VOUCHER_COLUMNS.find(([key]) => key === col)?.[1] || col;
                  const index = columns.indexOf(col);
                  return (
                    <div key={col} className="space-y-1 rounded border border-border p-2">
                      <div className="flex items-center gap-2">
                        <label className="flex flex-1 gap-2 text-sm">
                          <input type="checkbox" checked={index >= 0} onChange={(e) => onChange({
                            ...design, columns: e.target.checked ? [...columns, col] : columns.filter(key => key !== col),
                          })} />
                          {name}
                        </label>
                        {index >= 0 && <>
                          <Button type="button" variant="secondary" disabled={index === 0} aria-label={`Move ${name} up`} onClick={() => move(col, -1)}>↑</Button>
                          <Button type="button" variant="secondary" disabled={index === columns.length - 1} aria-label={`Move ${name} down`} onClick={() => move(col, 1)}>↓</Button>
                        </>}
                      </div>
                      {index >= 0 && <div className="grid grid-cols-2 gap-2">
                        {(["en", "ar"] as const).map((lang) => (
                          <Input key={lang} aria-label={`${name} label in ${lang === "en" ? "English" : "Arabic"}`}
                            placeholder={lang === "en" ? "English label" : "Arabic label"} maxLength={45}
                            dir={lang === "ar" ? "rtl" : "auto"} value={design.labels?.[col]?.[lang] || ""}
                            onChange={(e) => onChange({
                              ...design,
                              labels: { ...design.labels, [col]: { en: "", ar: "", ...design.labels?.[col], [lang]: e.target.value } },
                            })} />
                        ))}
                      </div>}
                    </div>
                  );
                })}
              </div>
            </details>
            <label className="flex gap-2 text-sm">
              <input type="checkbox" checked={design.showFooter === true} onChange={(e) => onChange({ ...design, showFooter: e.target.checked })} />
              Show footer message
            </label>
            {design.showFooter && <Input value={design.footer || ""} maxLength={160} aria-label="Footer message"
              onChange={(e) => onChange({ ...design, footer: e.target.value })} />}
          </>
        )}
      </section>
      <section className="space-y-3 border-t border-border pt-4" aria-label="Descriptions and language">
        <h3 className="text-sm font-semibold">Descriptions and language</h3>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          <input type="checkbox" aria-label="Follow company print language" checked={design.english !== true} onChange={(e) => onChange({ ...design, english: !e.target.checked })} />
          <span className="font-semibold">Follow company print language</span>
          <span className="text-xs text-muted">On uses the company print language for headings and amounts. Off uses English. The default description below has its own Arabic switch.</span>
        </label>
        <label className="flex gap-2 text-sm">
          <input type="checkbox" checked={design.useDefaultDescription === true} onChange={(e) => onChange({ ...design, useDefaultDescription: e.target.checked })} />
          Use default description
        </label>
        {design.useDefaultDescription && <div className="space-y-3">
          <DescriptionTemplate kind={kind} value={design.defaultDescription || ""} arabic={false}
            onChange={(value) => onChange({ ...design, defaultDescription: value })} />
          <label className="flex gap-2 text-sm">
            <input type="checkbox" checked={design.descriptionArabic === true}
              onChange={(e) => onChange({ ...design, descriptionArabic: e.target.checked })} />
            Add Arabic to the default description
          </label>
          {design.descriptionArabic && <DescriptionTemplate kind={kind} value={design.defaultDescriptionAr || ""} arabic
            onChange={(value) => onChange({ ...design, defaultDescriptionAr: value })} />}
          <p className="text-xs text-muted">Balance phrases are omitted when the balance is below 1 in the company currency. Put an amount-only balance placeholder on its own line with its label to hide that whole line when there is no balance to show.</p>
        </div>}
      </section>
      <section className="space-y-3 border-t border-border pt-4" aria-label={kind === "receipt" ? "Signatures and copies" : "Signatures"}>
        <h3 className="text-sm font-semibold">{kind === "receipt" ? "Signatures and copies" : "Signatures"}</h3>
        <div className="grid gap-2 text-sm">
          <label className="flex flex-wrap items-center gap-2">
            <input type="checkbox" aria-label="Approved by signature" checked={design.approvedBy === true} onChange={(e) => onChange({ ...design, approvedBy: e.target.checked })} />
            <span className="font-semibold">Approved by signature (manager)</span>
            <span className="text-xs text-muted">{kind === "receipt" ? "Prints beside the authorized signature." : "Prints between Received by and Authorized signature."}</span>
          </label>
        </div>
        {kind === "receipt" ? (
          <label className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold">Default copies when printing a receipt</span>
            <Select aria-label="Default copies when printing a receipt" value={String(design.copies ?? 1)}
              onChange={(e) => onChange({ ...design, copies: Number(e.target.value) })}>
              {[1, 2, 3, 4].map((n) => <option key={n} value={String(n)}>{n}</option>)}
            </Select>
            <span className="text-xs text-muted">The Copies box in the receipt print preview starts with this number. Copy 1 is the simple receipt when ticked, the other copies are the normal receipt. Save PDF makes one copy.</span>
          </label>
        ) : null}
        <div className="grid gap-2 rounded border border-border p-2 text-sm" aria-label="Stamp, signature and customer copy">
            <label className="flex items-center gap-2">
              <input type="checkbox" aria-label="Print the company stamp" checked={design.showStamp !== false} onChange={(e) => onChange({ ...design, showStamp: e.target.checked })} />
              Print the company stamp
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" aria-label="Print the signature picture" checked={design.showSignature !== false} onChange={(e) => onChange({ ...design, showSignature: e.target.checked })} />
              Print the signature picture
            </label>
            <ImageUpload label={kind === "receipt" ? "Signature picture for receipts only" : "Signature picture for payment vouchers only"} preserveAlpha
              value={design.signatureUrl || ""} onChange={(url) => onChange({ ...design, signatureUrl: url || undefined })} />
            <p className="text-xs text-muted">{design.signatureUrl ? "This picture is used on this voucher instead of the invoice signature. A user's own signature (Settings, Company profile) still wins. Remove it to go back to the invoice signature." : (kind === "receipt" ? "Optional: upload a signature picture for receipts. Payment vouchers use it too unless they have their own. Empty = the invoice signature." : "Optional: upload a signature picture for payment vouchers. Empty = the receipt signature picture, else the invoice signature.")}</p>
            <p className="text-xs text-muted">Each one is separate: stamp only or signature only both work. The Authorized signature line stays. The company stamp also needs the stamp switch in Invoice Design.</p>
            {kind === "receipt" ? <>
              <label className="flex items-center gap-2">
                <input type="checkbox" aria-label="Customer copy mark" checked={design.customerCopy === true} onChange={(e) => onChange({ ...design, customerCopy: e.target.checked })} />
                Customer copy mark (top right) on the simple receipt
              </label>
              {design.customerCopy === true ? <Input value={design.customerCopyText || ""} maxLength={30} aria-label="Customer copy mark text" placeholder="Customer copy"
                onChange={(e) => onChange({ ...design, customerCopyText: e.target.value })} /> : null}
            </> : null}
        </div>
      </section>
    </fieldset>
  );
}

function DescriptionTemplate({ kind, value, arabic, onChange }: {
  kind: VoucherLayoutKind; value: string; arabic: boolean; onChange: (value: string) => void;
}) {
  const standard = standardVoucherDescription(kind, arabic);
  const title = arabic ? "Arabic description template" : "English description template";
  return <div className="space-y-2">
    <label className="block text-sm font-medium">
      {title}
      <Textarea aria-label={title} className="mt-1" value={value} placeholder={standard} rows={4}
        maxLength={400} dir={arabic ? "rtl" : "auto"} onChange={(e) => onChange(e.target.value)} />
    </label>
    <div className="flex flex-wrap gap-2">
      <Select aria-label={`Insert placeholder into ${title}`} value="" onChange={(e) => {
        if (!e.target.value) return;
        const base = value || standard;
        const next = `${base}\n{${e.target.value}}`;
        if (next.length <= 400) onChange(next);
      }}>
        <option value="">Insert placeholder</option>
        {voucherDescriptionPlaceholders(kind).map(([key, label]) => <option key={key} value={key}>{label} · {key}</option>)}
      </Select>
      <Button type="button" variant="secondary" onClick={() => onChange(standard)}>Use standard wording</Button>
    </div>
  </div>;
}
