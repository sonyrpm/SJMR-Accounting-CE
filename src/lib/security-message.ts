/** Distinguishes a missing preview service from a wrong password or a LAN rejection. */
export function securityFailureMessage(input: {
  network: boolean;
  electron: boolean;
  status: number;
  json: boolean;
  error?: string;
}): string {
  if (input.network) {
    return input.electron
      ? "SuperAdmin security is only available on the main PC."
      : "SuperAdmin security service unavailable in preview.";
  }
  if (!input.json || input.status === 404 || input.status === 405 && !input.error) {
    return "SuperAdmin security service unavailable in preview.";
  }
  const error = String(input.error || "").trim();
  if (error) return error;
  return "SuperAdmin security was not accepted.";
}
