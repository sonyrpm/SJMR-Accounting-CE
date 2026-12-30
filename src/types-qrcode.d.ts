declare module "qrcode" {
  type BitMatrix = { size: number; get(row: number, col: number): number };
  export function create(text: string, options?: { errorCorrectionLevel?: "L" | "M" | "Q" | "H" }): { modules: BitMatrix };
  const QRCode: { create: typeof create };
  export default QRCode;
}
