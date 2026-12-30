/** Dark mode for the Android client only. The office browser never turns this on. */
export const CLIENT_DARK_KEY = "sjmr-client-dark";

export function clientDarkWanted(userAgent: string, stored: string | null) {
  return /SJMRAndroid\//.test(userAgent) && stored === "1";
}

export function applyClientDark(on: boolean) {
  if (typeof document === "undefined") return;
  if (on) document.documentElement.setAttribute("data-sjmr-dark", "1");
  else document.documentElement.removeAttribute("data-sjmr-dark");
}
