import { useEffect, useState } from "react";
import { brandingAttribution, DEFAULT_SOFTWARE_NAME, type PublicBranding, FALLBACK_BRANDING } from "@/lib/branding";
import { loadPublicBranding } from "@/lib/branding-api";

export function usePublicBranding() {
  const [branding, setBranding] = useState<PublicBranding>(FALLBACK_BRANDING);
  useEffect(() => {
    let live = true;
    void loadPublicBranding().then((row) => {
      if (live) setBranding(row);
    });
    return () => {
      live = false;
    };
  }, []);
  return branding;
}

function phoneHref(phone: string) {
  const href = phone.replace(/[^\d+]/g, "");
  return href ? `tel:${href}` : "";
}

export function BrandFooter({
  productName,
  branding,
  version,
  compact = false,
}: {
  productName?: string | null;
  branding?: PublicBranding | null;
  version?: string | null;
  /** Left-aligned, no top margin: the About box footer strip. */
  compact?: boolean;
}) {
  const row = branding || FALLBACK_BRANDING;
  const year = new Date().getFullYear();
  const line = brandingAttribution(productName || DEFAULT_SOFTWARE_NAME, row.vendor, year);
  const site = row.website.trim();
  const phone = row.phone.trim();
  const shownVersion = (version || row.version || "").trim();
  return (
    <footer className={compact ? "min-w-0 space-y-0.5 text-left text-xs leading-5 text-muted" : "mt-6 space-y-1 text-center text-xs leading-5 text-muted"}>
      <p>{line}</p>
      <p className={compact ? "flex flex-wrap items-center gap-x-3 gap-y-1" : "flex flex-wrap items-center justify-center gap-x-3 gap-y-1"}>
        {row.email ? (
          <a className="underline-offset-2 hover:underline" href={`mailto:${row.email}`}>
            {row.email}
          </a>
        ) : null}
        {phone && phoneHref(phone) ? (
          <a className="underline-offset-2 hover:underline" href={phoneHref(phone)}>
            {phone}
          </a>
        ) : null}
        {site ? (
          <a className="underline-offset-2 hover:underline" href={site} target="_blank" rel="noreferrer">
            {site.replace(/^https?:\/\//, "")}
          </a>
        ) : null}
      </p>
      {shownVersion && !compact ? <p>Version {shownVersion}</p> : null}
    </footer>
  );
}
