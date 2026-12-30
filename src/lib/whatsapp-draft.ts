// Community Edition: WhatsApp is part of the paid edition. These text helpers stay for the print preview and return nothing to send.
export type WhatsAppDraft = { to: string; name: string; data: string; text: string; at: string };
export const WHATSAPP_DRAFT_EVENT = "sjmr-whatsapp-draft";

export function firstWhatsAppNumber(..._values: Array<string | null | undefined>): string {
  return "";
}

export function draftText(_kind: string, _docNo: string): string {
  return "";
}

export function reportDraftText(_title: string): string {
  return "";
}

export function docLabel(kind: string, docNo: string): string {
  return `${kind} ${docNo}`.trim();
}
