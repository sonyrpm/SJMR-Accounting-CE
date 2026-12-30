// Fix 955: a safety copy no longer stops the books while it is packed.
// Before, the books engine packed (gzip) its whole folder itself and answered nobody until that was done: seconds on every click.
// Now the engine only writes its folder, as it is, into one plain .tar file beside the books (a fraction of a second); packing and
// checking happen outside the engine. The file inside a safety copy is the same as before: a .tar.gz of the books folder.
// Node only (the main PC). The caller has run a checkpoint and the engine does nothing else meanwhile (one operation at a time).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const BLOCK = 512;
const PIECE = 4 * 1024 * 1024;
/** Left by a running engine; it belongs to that engine and not to the copy. */
const SKIP = new Set(["postmaster.pid"]);

/** The plain copy lies beside the books folder (never in the safety copy folder, which can be another drive), and only for a moment. */
export const snapshotFile = (dataDir) => `${path.resolve(dataDir)}.copying.tar`;

export function clearSnapshot(dataDir) {
  try {
    fs.rmSync(snapshotFile(dataDir), { force: true });
  } catch {
    /* tried again at the next copy */
  }
}

function header(name, size, dir, mtime) {
  if (Buffer.byteLength(name) > 100) throw new Error(`The name is too long for the copy: ${name}`);
  const h = Buffer.alloc(BLOCK);
  const octal = (value, at, length) => h.write(Math.floor(value).toString(8).padStart(length - 1, "0"), at, "latin1");
  h.write(name, 0, "utf8");
  octal(dir ? 0o755 : 0o666, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(mtime, 136, 12);
  h.fill(" ", 148, 156);
  h.write(dir ? "5" : "0", 156, "latin1");
  h.write("ustar\u000000", 257, "latin1");
  let sum = 0;
  for (const byte of h) sum += byte;
  h.write(`${sum.toString(8).padStart(6, "0")}\u0000 `, 148, "latin1");
  return h;
}

/** Writes every folder and file of `dir` into the tar file `out`. Throws when a file could not be read whole; nothing is left behind then. */
export function writeFolderTar(dir, out) {
  const target = fs.openSync(out, "w", 0o600);
  const buf = Buffer.allocUnsafe(PIECE);
  let used = 0;
  let files = 0;
  let bytes = 0;
  const flush = () => {
    let at = 0;
    while (at < used) at += fs.writeSync(target, buf, at, used - at);
    used = 0;
  };
  const put = (data) => {
    if (used + data.length > PIECE) flush();
    data.copy(buf, used);
    used += data.length;
  };
  const addFile = (file, name) => {
    const fd = fs.openSync(file, "r");
    try {
      const st = fs.fstatSync(fd);
      put(header(name, st.size, false, st.mtimeMs / 1000));
      let left = st.size;
      while (left > 0) {
        if (used === PIECE) flush();
        const got = fs.readSync(fd, buf, used, Math.min(PIECE - used, left), null);
        if (!got) throw new Error(`The file ${name} changed while it was copied.`);
        used += got;
        left -= got;
      }
      const rest = st.size % BLOCK;
      if (rest) put(Buffer.alloc(BLOCK - rest));
      files += 1;
      bytes += st.size;
    } finally {
      fs.closeSync(fd);
    }
  };
  const walk = (folder, prefix) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      if (!prefix && SKIP.has(entry.name)) continue;
      const file = path.join(folder, entry.name);
      const name = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) {
        put(header(name, 0, true, fs.statSync(file).mtimeMs / 1000));
        walk(file, name);
      } else if (entry.isFile()) addFile(file, name);
    }
  };
  let done = false;
  try {
    walk(dir, "");
    put(Buffer.alloc(2 * BLOCK));
    flush();
    done = true;
    return { files, bytes };
  } finally {
    fs.closeSync(target);
    if (!done) fs.rmSync(out, { force: true });
  }
}

/** The packed bytes (.tar.gz) of a plain tar file. The packing runs beside the main program, which keeps answering. */
export async function gzipFile(file) {
  const parts = [];
  for await (const part of fs.createReadStream(file, { highWaterMark: 1024 * 1024 }).pipe(zlib.createGzip())) parts.push(part);
  const all = Buffer.concat(parts);
  return new Uint8Array(all.buffer, all.byteOffset, all.length);
}
