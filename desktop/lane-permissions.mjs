// Community Edition: no office network, VPN or shared folders, so every network action is refused.
const OFF = "This is part of the paid edition.";
/** @param {unknown} _raw @param {unknown} _role @returns {{view: boolean, edit: boolean}} */
export function clientVpnAccess(_raw, _role) { return { view: false, edit: false }; }
/** @param {unknown} _input @returns {{ok: boolean, error: string}} */
export function laneActionAllowed(_input) { return { ok: false, error: OFF }; }
export function clientVpnDecision() { return { ok: false, error: OFF }; }
export async function decideClientVpnAccess() { return { ok: false, error: OFF }; }
export function clientVpnVisible() { return false; }
export function vpnDevActorAllowed() { return false; }
export function vpnConfigDecision() { return { ok: false, error: OFF }; }
export function customerVpnText() { return "VPN is part of the paid edition"; }
export function clientVpnStartup() { return "disabled"; }
export async function connectSavedClient() { return { ok: false, error: OFF }; }
