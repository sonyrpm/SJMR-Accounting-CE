export type ROPictureFiles = Record<string, string>;
type PictureHost = {
  roPictures?: (action: string, body: Record<string, unknown>) => Promise<unknown>;
};
export async function roPictureCall(
  action: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const host = (globalThis as { __sjmrFnHost?: () => PictureHost }).__sjmrFnHost?.();
  if (!host?.roPictures) throw new Error("Picture storage requires the main PC books service");
  return host.roPictures(action, body);
}
