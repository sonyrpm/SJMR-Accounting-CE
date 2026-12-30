// Community Edition: WhatsApp is part of the paid edition, so the send buttons never show.
type WaProps = { [key: string]: unknown };

export function whatsappManualAllowed(_settings: unknown, _canSend: boolean, _screen: string) {
  return false;
}

export function whatsappSendMeAllowed(_settings: unknown, _canSend: boolean) {
  return false;
}

export function WhatsAppSendButton(_props: WaProps) {
  return null;
}

export function WhatsAppSendMeButton(_props: WaProps) {
  return null;
}
