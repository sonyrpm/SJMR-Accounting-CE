/** Fix 292: the company pictures (logo, stamp, signature, program logo and icon) are stored as base64 text and made every "me" answer several hundred KB. */
export const ME_IMAGE_FIELDS = ["logo_url", "stamp_url", "signature_url", "software_logo_url", "software_icon_url"] as const;

/** A short tag of the pictures. Not a security hash: it only tells the window whether its copy is still the same. */
export function imagesTagOf(settings: Record<string, unknown>): string {
  let h = 2166136261;
  let n = 0;
  for (const key of ME_IMAGE_FIELDS) {
    const text = String(settings[key] ?? "");
    n += text.length;
    for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 16777619) >>> 0;
    h = Math.imul(h ^ 124, 16777619) >>> 0;
  }
  return `${h.toString(16)}-${n}`;
}

