// Fix 700: safety copy files are written and read in pieces. The file format is unchanged (the same encrypted v2 envelope that
// encodeSafetyBackup / decodeSafetyBackup in backup-codec.mjs make and read), but the main PC no longer builds the whole copy several
// times over in memory (base64, JSON, encrypt, base64, JSON) and gives other requests a turn between pieces. On books with 50,000
// invoices a safety copy took 36.7 s, held up every other request for up to 14.9 s at a time and used 3.4 GB of memory.
// Node only (the main PC); the window never loads this file.
import crypto from "node:crypto";
import fs from "node:fs";
import { decodeSafetyBackup, safetyEnvelope } from "./backup-codec.mjs";

/** Archive bytes per piece: a multiple of 3 so the base64 of the pieces joins up exactly. */
export const PIECE = 3 * 1024 * 1024;
const PLAIN_HEAD = '{"kind":"sjmr-safety-copy","archive":"';
const PLAIN_TAIL = '"}';
const turn = () => new Promise((resolve) => setImmediate(resolve));

/** Base64 of a byte stream, written out in whole 3-byte groups; finish() writes the rest with its padding. */
function base64Writer(write) {
  let carry = Buffer.alloc(0);
  return {
    async push(bytes) {
      if (!bytes || !bytes.length) return;
      const all = carry.length ? Buffer.concat([carry, bytes]) : Buffer.from(bytes);
      const whole = all.length - (all.length % 3);
      if (whole) await write(all.subarray(0, whole).toString("base64"));
      carry = Buffer.from(all.subarray(whole));
    },
    async finish() {
      if (carry.length) await write(carry.toString("base64"));
      carry = Buffer.alloc(0);
    },
  };
}

/**
 * Writes the safety copy file. encrypted=false writes the gzip archive as it is (as before); encrypted=true writes the same envelope
 * as encodeSafetyBackup: {"v":2,...,"data":"<base64 of AES-GCM(JSON {kind, archive: base64(archive)}) and its tag>"}.
 * The file is flushed to disk before it is closed.
 * @param {string} file @param {Uint8Array} bytes @param {boolean} encrypted
 */
export async function writeSafetyCopyFile(file, bytes, encrypted, { piece = PIECE } = {}) {
  if (piece % 3) throw new Error("piece must be a multiple of 3");
  const fh = await fs.promises.open(file, "w");
  try {
    const write = async (data) => { await fh.write(data); };
    if (!encrypted) {
      for (let i = 0; i < bytes.length; i += piece) {
        await fh.write(bytes.subarray(i, i + piece));
        await turn();
      }
    } else {
      const env = safetyEnvelope();
      const json = JSON.stringify({ ...env.head, data: "" });
      if (!json.endsWith('"data":""}')) throw new Error("Unexpected backup envelope.");
      await write(json.slice(0, -2));
      const key = env.key();
      let cipher;
      try {
        cipher = crypto.createCipheriv("aes-256-gcm", key, env.iv, { authTagLength: 16 });
      } finally {
        key.fill(0);
      }
      cipher.setAAD(env.aad);
      const out = base64Writer(write);
      await out.push(cipher.update(PLAIN_HEAD, "utf8"));
      for (let i = 0; i < bytes.length; i += piece) {
        await out.push(cipher.update(Buffer.from(bytes.buffer, bytes.byteOffset + i, Math.min(piece, bytes.length - i)).toString("base64"), "utf8"));
        await turn();
      }
      await out.push(cipher.update(PLAIN_TAIL, "utf8"));
      await out.push(cipher.final());
      await out.push(cipher.getAuthTag());
      await out.finish();
      await write('"}');
    }
    await fh.sync();
  } finally {
    await fh.close();
  }
}

async function readAt(fh, position, length) {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await fh.read(buf, 0, length, position);
  return buf.subarray(0, bytesRead);
}

const notMine = () => Object.assign(new Error("not a piece-readable safety copy"), { notMine: true });

/**
 * Reads an encrypted safety copy in the usual envelope back to its gzip archive, piece by piece. Nothing is returned until the
 * authentication tag has been checked. Throws for anything else (plain gzip, older layouts, damage): readSafetyCopy then uses the
 * whole-file reader, which gives the same answer or the same error as before Fix 700.
 * @param {string} file
 * @returns {Promise<Uint8Array>}
 */
export async function readSafetyCopyFile(file, { piece = 4 * 1024 * 1024, nativeDigest = false } = {}) {
  if (piece % 4) throw new Error("piece must be a multiple of 4");
  const fh = await fs.promises.open(file, "r");
  try {
    const size = (await fh.stat()).size;
    const text = (await readAt(fh, 0, Math.min(size, 4096))).toString("latin1");
    const at = text.indexOf('"data":"');
    if (at <= 0 || size < 2 || (await readAt(fh, size - 2, 2)).toString("latin1") !== '"}') throw notMine();
    let head;
    try { head = JSON.parse(text.slice(0, at) + '"data":""}'); } catch { throw notMine(); }
    const env = safetyEnvelope(head);
    if (!env) throw notMine();
    const dataStart = at + '"data":"'.length;
    const dataLen = size - 2 - dataStart;
    if (dataLen < 24 || dataLen % 4) throw notMine();
    const key = env.key();
    let decipher;
    try {
      decipher = crypto.createDecipheriv("aes-256-gcm", key, env.iv, { authTagLength: 16 });
    } finally {
      key.fill(0);
    }
    decipher.setAAD(env.aad);
    // plaintext = PLAIN_HEAD + base64(archive) + PLAIN_TAIL; the archive is decoded into one buffer as the plaintext arrives
    const digest = nativeDigest ? crypto.createHash("sha256") : null;
    const archive = nativeDigest ? null : Buffer.alloc(Math.ceil((dataLen / 4) * 3 * 0.75) + 16);
    let archiveLen = 0;
    let headText = "";
    let b64 = "";
    const takePlain = (plain) => {
      let s = plain.toString("latin1");
      if (headText.length < PLAIN_HEAD.length) {
        const need = PLAIN_HEAD.length - headText.length;
        headText += s.slice(0, need);
        s = s.slice(need);
        if (headText.length === PLAIN_HEAD.length && headText !== PLAIN_HEAD) throw notMine();
      }
      b64 += s;
    };
    const decode = (last) => {
      let s = b64;
      if (last) {
        if (!s.endsWith(PLAIN_TAIL)) throw notMine();
        s = s.slice(0, -PLAIN_TAIL.length);
        if (s.length % 4) throw notMine();
        b64 = "";
      } else {
        const usable = Math.max(0, s.length - PLAIN_TAIL.length);
        const whole = usable - (usable % 4);
        b64 = s.slice(whole);
        s = s.slice(0, whole);
      }
      if (!s) return;
      if (/[^A-Za-z0-9+/=]/.test(s)) throw notMine();
      const block = Buffer.from(s, "base64");
      if (digest) digest.update(block);
      else archiveLen += block.copy(archive, archiveLen);
    };
    let cipherHeld = Buffer.alloc(0); // the last 16 bytes read so far: at the end, the tag
    let carry = "";
    for (let pos = dataStart; pos < dataStart + dataLen; pos += piece) {
      const chunk = carry + (await readAt(fh, pos, Math.min(piece, dataStart + dataLen - pos))).toString("latin1");
      if (/[^A-Za-z0-9+/=]/.test(chunk)) throw notMine();
      const whole = chunk.length - (chunk.length % 4);
      carry = chunk.slice(whole);
      const bytes = Buffer.concat([cipherHeld, Buffer.from(chunk.slice(0, whole), "base64")]);
      const give = Math.max(0, bytes.length - 16);
      cipherHeld = Buffer.from(bytes.subarray(give));
      if (give) {
        takePlain(decipher.update(bytes.subarray(0, give)));
        decode(false);
      }
      await turn();
    }
    if (carry || cipherHeld.length !== 16) throw notMine();
    decipher.setAuthTag(cipherHeld);
    try {
      takePlain(decipher.final());
    } catch {
      throw notMine();
    }
    if (headText !== PLAIN_HEAD) throw notMine();
    decode(true);
    if (digest) return digest.digest("hex");
    if (archive[0] !== 0x1f || archive[1] !== 0x8b) throw notMine();
    return new Uint8Array(archive.buffer, archive.byteOffset, archiveLen);
  } finally {
    await fh.close();
  }
}

/**
 * The gzip archive of a safety copy file (plain or encrypted). The usual encrypted envelope is read in pieces; any other file, and any
 * file the piece reader does not accept, goes through decodeSafetyBackup exactly as before, so the answers and errors are unchanged.
 * @param {string} file
 */
export async function readSafetyCopy(file) {
  try {
    return await readSafetyCopyFile(file);
  } catch {
    return decodeSafetyBackup(await fs.promises.readFile(file));
  }
}
