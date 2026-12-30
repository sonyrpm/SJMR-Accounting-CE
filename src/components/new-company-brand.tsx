import { ImageUpload } from "@/components/image-upload";
import { BRAND_CHANGE_HINT, PLACEHOLDER_LOGO, PLACEHOLDER_SIGNATURE, PLACEHOLDER_STAMP, type BrandImages } from "@/lib/company-brand";

/** Optional logo, stamp and signature of a new company; a picture left out keeps the neutral placeholder. */
export function NewCompanyBrand({ value, onChange }: { value: BrandImages; onChange: (patch: BrandImages) => void }) {
  return (
    <div className="space-y-3 rounded-lg border border-border bg-sunken/40 p-3">
      <div>
        <div className="text-sm font-semibold">Logo, stamp and signature (optional)</div>
        <p className="text-xs text-muted">
          They print on your invoices. If you skip one, a neutral placeholder is used. You can change them any time: {BRAND_CHANGE_HINT}.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <ImageUpload label="Company logo" value={value.logoUrl || PLACEHOLDER_LOGO} onChange={(url) => onChange({ logoUrl: url || "" })} />
        <ImageUpload label="Company stamp" preserveAlpha value={value.stampUrl || PLACEHOLDER_STAMP} onChange={(url) => onChange({ stampUrl: url || "" })} />
        <ImageUpload label="Authorized signature" preserveAlpha value={value.signatureUrl || PLACEHOLDER_SIGNATURE} onChange={(url) => onChange({ signatureUrl: url || "" })} />
      </div>
    </div>
  );
}
