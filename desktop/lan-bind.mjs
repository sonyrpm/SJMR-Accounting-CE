/** Books listen address. Office LAN on: every network card (other office PCs and phones); off: this PC only. */
export function lanBindAddress(enabled) {
  return enabled === true ? "0.0.0.0" : "127.0.0.1";
}
