const ITERATIONS = 100_000;

function bytesToB64(bytes: Uint8Array) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function b64ToBytes(b64: string) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

export function canSubtle() {
  try {
    return typeof globalThis.crypto?.subtle?.digest === "function";
  } catch {
    return false;
  }
}

function rotr(n: number, x: number) {
  return (x >>> n) | (x << (32 - n));
}

function sha256(message: Uint8Array) {
  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
    0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
    0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
    0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
    0xc67178f2,
  ];
  const bitLen = message.length * 8;
  const withPad = new Uint8Array(((message.length + 9 + 63) >> 6) << 6);
  withPad.set(message);
  withPad[message.length] = 0x80;
  const view = new DataView(withPad.buffer);
  view.setUint32(withPad.length - 4, bitLen);
  let h0 = 0x6a09e667,
    h1 = 0xbb67ae85,
    h2 = 0x3c6ef372,
    h3 = 0xa54ff53a,
    h4 = 0x510e527f,
    h5 = 0x9b05688c,
    h6 = 0x1f83d9ab,
    h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  for (let i = 0; i < withPad.length; i += 64) {
    for (let t = 0; t < 16; t += 1) w[t] = view.getUint32(i + t * 4);
    for (let t = 16; t < 64; t += 1) {
      const s0 = rotr(7, w[t - 15]) ^ rotr(18, w[t - 15]) ^ (w[t - 15] >>> 3);
      const s1 = rotr(17, w[t - 2]) ^ rotr(19, w[t - 2]) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
    }
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4,
      f = h5,
      g = h6,
      h = h7;
    for (let t = 0; t < 64; t += 1) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[t] + w[t]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, h0);
  ov.setUint32(4, h1);
  ov.setUint32(8, h2);
  ov.setUint32(12, h3);
  ov.setUint32(16, h4);
  ov.setUint32(20, h5);
  ov.setUint32(24, h6);
  ov.setUint32(28, h7);
  return out;
}

function hmacSha256(key: Uint8Array, data: Uint8Array) {
  const block = 64;
  let k = key;
  if (k.length > block) k = sha256(k);
  const ipad = new Uint8Array(block);
  const opad = new Uint8Array(block);
  ipad.set(k);
  opad.set(k);
  for (let i = 0; i < block; i += 1) {
    ipad[i] ^= 0x36;
    opad[i] ^= 0x5c;
  }
  const inner = new Uint8Array(block + data.length);
  inner.set(ipad);
  inner.set(data, block);
  const hashed = sha256(inner);
  const outer = new Uint8Array(block + 32);
  outer.set(opad);
  outer.set(hashed, block);
  return sha256(outer);
}

function pbkdf2Js(password: string, salt: Uint8Array, iterations: number, dkLen: number) {
  const pass = new TextEncoder().encode(password);
  const out = new Uint8Array(dkLen);
  const blockCount = Math.ceil(dkLen / 32);
  for (let i = 1; i <= blockCount; i += 1) {
    const block = new Uint8Array(salt.length + 4);
    block.set(salt);
    block[salt.length] = (i >>> 24) & 0xff;
    block[salt.length + 1] = (i >>> 16) & 0xff;
    block[salt.length + 2] = (i >>> 8) & 0xff;
    block[salt.length + 3] = i & 0xff;
    let u = hmacSha256(pass, block);
    const t = u.slice();
    for (let j = 1; j < iterations; j += 1) {
      u = hmacSha256(pass, u);
      for (let k = 0; k < 32; k += 1) t[k] ^= u[k];
    }
    out.set(t.subarray(0, Math.min(32, dkLen - (i - 1) * 32)), (i - 1) * 32);
  }
  return out;
}

async function derive(password: string, salt: Uint8Array) {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (subtle && typeof subtle.importKey === "function" && typeof subtle.deriveBits === "function") {
      const key = await subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
      const bits = await subtle.deriveBits(
        { name: "PBKDF2", salt: salt as BufferSource, iterations: ITERATIONS, hash: "SHA-256" },
        key,
        256,
      );
      return new Uint8Array(bits);
    }
  } catch {
    /* fall through to JS */
  }
  return pbkdf2Js(password, salt, ITERATIONS, 32);
}

async function deriveStored(password: string, salt: Uint8Array, iterations: number, length: number) {
  if (iterations === ITERATIONS && length === 32) return derive(password, salt);
  try {
    const subtle = globalThis.crypto?.subtle;
    if (subtle && typeof subtle.importKey === "function" && typeof subtle.deriveBits === "function") {
      const key = await subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
      const bits = await subtle.deriveBits(
        { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
        key,
        length * 8,
      );
      return new Uint8Array(bits);
    }
  } catch {
    /* fall through */
  }
  return pbkdf2Js(password, salt, iterations, length);
}

export async function sha256Hex(text: string) {
  const bytes = new TextEncoder().encode(text);
  try {
    const subtle = globalThis.crypto?.subtle;
    if (subtle && typeof subtle.digest === "function") {
      const buf = await subtle.digest("SHA-256", bytes as BufferSource);
      return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    /* HTTP LAN / missing WebCrypto — use the JS fallback below */
  }
  return [...sha256(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashPassword(password: string) {
  const salt = new Uint8Array(16);
  try {
    if (typeof globalThis.crypto?.getRandomValues === "function") {
      globalThis.crypto.getRandomValues(salt);
    } else {
      for (let i = 0; i < 16; i += 1) salt[i] = Math.floor(Math.random() * 256);
    }
  } catch {
    for (let i = 0; i < 16; i += 1) salt[i] = Math.floor(Math.random() * 256);
  }
  const hash = await derive(password, salt);
  return `pbkdf2$${ITERATIONS}$${bytesToB64(salt)}$${bytesToB64(hash)}`;
}

export async function verifyPassword(password: string, stored: string | null | undefined) {
  if (!stored) return false;
  if (stored.startsWith("plain$")) return stored.slice(6) === password;
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") {
    return stored === password;
  }
  const iterations = Number(parts[1]);
  const salt = b64ToBytes(parts[2]);
  const expected = b64ToBytes(parts[3]);
  const actual = await deriveStored(password, salt, Number.isFinite(iterations) ? iterations : ITERATIONS, expected.length);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i += 1) diff |= actual[i] ^ expected[i];
  return diff === 0;
}
