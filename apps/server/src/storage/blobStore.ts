import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

/**
 * Content-addressed blob storage. Writes are atomic (temp file + rename) so a crash never
 * leaves a half-written blob under its final name. Swap this for S3 by implementing the
 * same interface.
 */
export interface BlobStore {
  put(data: Buffer): Promise<string>;
  get(sha: string): Promise<Buffer>;
  pathFor(sha: string): string;
}

export function sha256(data: Buffer | string | Uint8Array): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function createFsBlobStore(root: string): BlobStore {
  fs.mkdirSync(root, { recursive: true });
  const pathFor = (sha: string) => {
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error('invalid blob id');
    return path.join(root, sha.slice(0, 2), sha.slice(2, 4), sha);
  };
  return {
    pathFor,
    async put(data) {
      const sha = sha256(data);
      const dest = pathFor(sha);
      if (fs.existsSync(dest)) return sha;
      await writeFileAtomic(dest, data);
      return sha;
    },
    get: (sha) => fsp.readFile(pathFor(sha)),
  };
}

/** Atomic write helper for derived files (caches, PDFs). */
export async function writeFileAtomic(dest: string, data: Buffer | Uint8Array): Promise<void> {
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, dest);
  } catch (e) {
    await fsp.rm(tmp, { force: true }); // never leave a half-written temp file behind
    throw e;
  }
}
