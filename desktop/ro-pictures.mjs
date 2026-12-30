import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
const assetPattern = /^[a-f0-9]{64}\.(?:jpg|png)$/;
export function roPictureFolder(companyName, companyId) {
  return `${
    String(companyName || "Company")
      .normalize("NFKC")
      .replace(/[^\p{L}\p{N} _-]/gu, "-")
      .trim()
      .slice(0, 60) || "Company"
  }--${crypto
    .createHash("sha256")
    .update(String(companyId || "main"))
    .digest("hex")
    .slice(0, 12)}`;
}
function decode(data, maxBytes = 300000) {
  if (
    typeof data !== "string" ||
    data.length > (maxBytes === 300000 ? 400000 : Math.ceil(maxBytes * 4 / 3) + 64) ||
    !/^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(data)
  )
    throw new Error(maxBytes === 300000 ? "RO picture must be a JPEG/PNG below 300 KB" : "Letterhead must be a JPEG/PNG below 1.5 MB");
  const bytes = Buffer.from(data.split(",")[1], "base64");
  if (bytes.length > maxBytes) throw new Error("Picture exceeds the size limit");
  const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const jpg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (data.startsWith("data:image/png") ? !png : !jpg)
    throw new Error("Invalid RO picture content");
  return { bytes, extension: png ? "png" : "jpg" };
}
function dimensions(bytes, maxPixels = 2000) {
  let width = 0,
    height = 0;
  if (bytes[0] === 137) {
    width = bytes.readUInt32BE(16);
    height = bytes.readUInt32BE(20);
  } else {
    let i = 2;
    while (i + 8 < bytes.length) {
      if (bytes[i++] !== 255) continue;
      let marker = bytes[i++];
      while (marker === 255) marker = bytes[i++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0xd8 || marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const size = bytes.readUInt16BE(i);
      if (size < 2 || i + size > bytes.length) break;
      if (
        [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(
          marker,
        )
      ) {
        height = bytes.readUInt16BE(i + 3);
        width = bytes.readUInt16BE(i + 5);
        break;
      }
      i += size;
    }
  }
  if (!width || !height || width > maxPixels || height > maxPixels)
    throw new Error(`Image must be decodable and no more than ${maxPixels} pixels per side`);
  return { width, height };
}
export function roPictureStore(root, action, body) {
  const folder = String(body.folder || "");
  if (!/^[\p{L}\p{N} _-]{1,60}--[a-f0-9]{12}$/u.test(folder))
    throw new Error("Invalid company picture folder");
  const dir = path.join(root, "Pictures", folder);
  if (
    fs.existsSync(path.join(root, "Pictures")) &&
    fs.lstatSync(path.join(root, "Pictures")).isSymbolicLink()
  )
    throw new Error("Pictures folder cannot be a link");
  if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink())
    throw new Error("Company Pictures folder cannot be a link");
  const write = (asset, data, maxBytes = 300000) => {
    if (!assetPattern.test(asset)) throw new Error("Invalid RO picture identity");
    const { bytes, extension } = decode(data, maxBytes);
    if (`${crypto.createHash("sha256").update(bytes).digest("hex")}.${extension}` !== asset)
      throw new Error("RO picture checksum failed");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, asset);
    if (fs.existsSync(file)) {
      if (fs.lstatSync(file).isSymbolicLink() || !fs.readFileSync(file).equals(bytes))
        throw new Error("RO picture identity collision");
      return;
    }
    const temp = path.join(dir, `.${crypto.randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temp, bytes, { flag: "wx" });
      fs.renameSync(temp, file);
    } finally {
      fs.rmSync(temp, { force: true });
    }
  };
  if (action === "list")
    return fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((name) => assetPattern.test(name) && fs.lstatSync(path.join(dir, name)).isFile())
      : [];
  if (action === "snapshot" || action === "snapshotLetterhead") {
    const files = roPictureStore(root, "read", body);
    const out = {};
    for (const [asset, data] of Object.entries(files)) {
      const stored = roPictureStore(root, action === "snapshotLetterhead" ? "uploadLetterhead" : "upload", { folder, data });
      out[asset] = stored;
    }
    return out;
  }
  if (action === "upload" || action === "uploadLetterhead") {
    const maxBytes = action === "uploadLetterhead" ? 1500000 : 300000;
    const { bytes, extension } = decode(body.data, maxBytes);
    const asset = `${crypto.createHash("sha256").update(bytes).digest("hex")}.${extension}`;
    const size = dimensions(bytes, action === "uploadLetterhead" ? 6000 : 2000);
    write(asset, body.data, maxBytes);
    return { asset, ...size };
  }
  if (action === "restore") {
    const files = body.files;
    if (
      !files ||
      typeof files !== "object" ||
      Array.isArray(files) ||
      Object.keys(files).length > 5000
    )
      throw new Error("Invalid RO picture backup");
    for (const [asset, data] of Object.entries(files)) {
      const decoded = decode(data, 1500000);
      dimensions(decoded.bytes, 6000);
      if (!assetPattern.test(asset)) throw new Error("Invalid RO picture backup filename");
    }
    for (const [asset, data] of Object.entries(files)) {
      write(asset, data, 1500000);
    }
    return { ok: true };
  }
  if (action === "read") {
    if (!Array.isArray(body.assets) || body.assets.length > 5000)
      throw new Error("Invalid RO picture list");
    const out = {};
    for (const asset of body.assets) {
      if (!assetPattern.test(asset)) throw new Error("Invalid RO picture identity");
      const file = path.join(dir, asset);
      if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) {
        // Pictures are not part of a backup: a document can be shown or printed without a picture that is not on this PC.
        if (body.tolerant === true) continue;
        throw new Error("Company RO picture is missing; restore Pictures before continuing");
      }
      const bytes = fs.readFileSync(file);
      if (bytes.length > 1500000) throw new Error("RO picture exceeds size limit");
      out[asset] =
        `data:image/${asset.endsWith(".png") ? "png" : "jpeg"};base64,${bytes.toString("base64")}`;
      decode(out[asset], 1500000);
      if (`${crypto.createHash("sha256").update(bytes).digest("hex")}.${asset.split(".").pop()}` !== asset)
        throw new Error("RO picture checksum failed");
    }
    return out;
  }
  throw new Error("Unknown RO picture operation");
}
