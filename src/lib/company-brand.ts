/** Logo, stamp and signature of a new company: the customer's own pictures, else the neutral placeholders. */
export const PLACEHOLDER_LOGO = "/logo-placeholder.png";
export const PLACEHOLDER_STAMP = "/stamp-placeholder.png";
export const PLACEHOLDER_SIGNATURE = "/signature-placeholder.png";

/** Where the customer changes the pictures later (shown next to the pickers and in the demo sign-in box). */
export const BRAND_CHANGE_HINT = "Settings > Company profile > Company logo, Company stamp, Authorized signature";

export type BrandImages = { logoUrl?: string; stampUrl?: string; signatureUrl?: string };

const MAX_IMAGE_CHARS = 1_500_000;

/** One picture: empty = not given (placeholder stays); otherwise an image data URL of a sane size. */
export function checkBrandImage(value: unknown, label: string): { ok: true; url: string } | { ok: false; error: string } {
  const url = typeof value === "string" ? value.trim() : "";
  if (!url) return { ok: true, url: "" };
  if (!/^data:image\/(png|jpeg|webp|gif|svg\+xml);/i.test(url)) return { ok: false, error: `${label} must be an image file.` };
  if (url.length > MAX_IMAGE_CHARS) return { ok: false, error: `${label} is too large. Use a smaller picture.` };
  return { ok: true, url };
}

/** The three pictures checked together; `set` holds only the ones the customer gave. */
export function checkBrandImages(profile: BrandImages): { ok: true; set: Record<"logo_url" | "stamp_url" | "signature_url", string> | Record<string, never> } | { ok: false; error: string } {
  const set: Record<string, string> = {};
  for (const [key, value, label] of [
    ["logo_url", profile.logoUrl, "The company logo"],
    ["stamp_url", profile.stampUrl, "The company stamp"],
    ["signature_url", profile.signatureUrl, "The signature"],
  ] as const) {
    const one = checkBrandImage(value, label);
    if (!one.ok) return one;
    if (one.url) set[key] = one.url;
  }
  return { ok: true, set };
}
