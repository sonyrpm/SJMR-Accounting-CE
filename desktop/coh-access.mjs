// Community Edition: COH Excel is part of the paid edition, so it is always off.
/** @param {boolean|null|undefined} _enabled @param {string|null|undefined} _role */
export function cohFeatureOn(_enabled, _role) {
  return false;
}

/** @param {boolean|null|undefined} _enabled @param {{developer?:boolean,loopback?:boolean,hostTrusted?:boolean}} _access */
export function cohDesktopFeatureOn(_enabled, _access = {}) {
  return false;
}
