// Community Edition: WhatsApp is part of the paid edition, so the dashboard WhatsApp card is always off.
export function whatsAppCardPref(_raw: unknown): { on: boolean; seen: string } {
  return { on: false, seen: "" };
}

export type WhatsAppCardItem = { id: string; from: string; name: string; at: string; kind: string; text: string };

export function unseenWhatsApp(_items: WhatsAppCardItem[], _seen: string): WhatsAppCardItem[] {
  return [];
}
