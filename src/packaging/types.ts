import fs from "node:fs/promises";
import path from "node:path";
import { readZip } from "../core/archive.js";

/**
 * Resulting package ZIP archive produced by the packaging engine.
 */
export class PackageArchive {
  private readonly buffer: Buffer;
  private readonly files: Record<string, Uint8Array>;

  public constructor(zipData: ArrayBuffer | Buffer | Uint8Array) {
    this.buffer = Buffer.from(new Uint8Array(zipData));
    this.files = readZip(this.buffer);
  }

  public toBuffer(): Buffer {
    return this.buffer;
  }

  public getFileNames(): readonly string[] {
    return Object.keys(this.getUnzipped());
  }

  public async saveTo(destinationZipPath: string): Promise<void> {
    const dir = path.dirname(destinationZipPath);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(destinationZipPath, this.buffer, { mode: 0o600, flag: "wx" });
  }

  public async extractTo(targetDirectory: string): Promise<readonly string[]> {
    const writtenPaths: string[] = [];
    const entries = Object.entries(this.getUnzipped());
    for (const [relativePath, data] of entries) {
      if (relativePath.endsWith("/")) continue;
      const fullPath = path.join(targetDirectory, relativePath);
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(fullPath, data, { mode: 0o600, flag: "wx" });
      writtenPaths.push(fullPath);
    }
    return Object.freeze(writtenPaths);
  }

  public getUnzipped(): Record<string, Uint8Array> {
    return this.files;
  }
}
