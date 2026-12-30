// Community Edition: WhatsApp is part of the paid edition, so the preview send buttons never show.
export type PreviewPdf = { name: string; data: string; text?: string; filenameValues?: Record<string, string | undefined> };
type PreviewProps = { [key: string]: unknown };

export function PreviewWhatsApp(_props: PreviewProps) {
  return null;
}

export function internalCopyKind(_kind: string) {
  return "";
}

export function PreviewInternalCopy(_props: PreviewProps) {
  return null;
}
