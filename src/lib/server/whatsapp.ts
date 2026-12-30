// Community Edition: WhatsApp is part of the paid edition.
export async function sendCustomerWhatsApp(_input: { data: { customerId: string; message: string } }): Promise<{ ok: boolean; note: string }> {
  return { ok: false, note: "WhatsApp is part of the paid edition." };
}
