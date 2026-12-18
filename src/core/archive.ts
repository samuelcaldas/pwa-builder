import crc32 from "crc-32";
import { unzipSync } from "fflate";
import { ValidationError } from "./errors.js";

export function readZip(data: Uint8Array): Record<string, Uint8Array> {
  if (data[0] !== 0x50 || data[1] !== 0x4b) {
    throw new ValidationError("Expected ZIP download, received non-ZIP data");
  }
  // fflate exposes sizes but does not check the CRC stored in the central directory.
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.length);
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > bytes.length || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length) {
    throw new ValidationError("Truncated ZIP download");
  }
  let offset = bytes.readUInt32LE(end + 16);
  const checksums = new Map<string, number>();
  let total = 0;
  const files = unzipSync(data, {
    filter({ name, originalSize }) {
      total += originalSize;
      if (total > 256 * 1024 * 1024 || checksums.size >= 10000 || checksums.has(name) ||
          /[\\:\x00]|^\//.test(name) || name.split("/").some(part => ["..", ".", "__proto__"].includes(part))) {
        throw new ValidationError("Unsafe or oversized ZIP entry");
      }
      if (offset + 46 > end || bytes.readUInt32LE(offset) !== 0x02014b50) {
        throw new ValidationError("Invalid ZIP directory");
      }
      checksums.set(name, bytes.readUInt32LE(offset + 16));
      offset += 46 + bytes.readUInt16LE(offset + 28) + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
      return true;
    }
  });
  if (!checksums.size) throw new ValidationError("Empty archive");
  for (const [name, expected] of checksums) {
    if ((crc32.buf(files[name]!) >>> 0) !== expected) throw new ValidationError("ZIP checksum mismatch");
  }
  return files;
}
