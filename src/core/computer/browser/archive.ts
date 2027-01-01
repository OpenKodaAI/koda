import { lstat, mkdir, realpath, symlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ZipEntry } from '../../storage';
import { MAX_LINK_BYTES, planArchive, resolveLinks, UnsafeArchive } from './archive-entries';

/** The streaming reader of `core/storage`. */
export interface ZipReader {
  list(path: string): ZipEntry[];
  open(path: string, entry: ZipEntry): Readable;
}

/**
 * Unpacks a browser archive into `folder`, which it creates (L23 §5.1). The caller has checked the
 * SHA-256 of the whole file. Links are accepted for macOS only, because its bundles need them. They
 * are created last, so nothing is written through one.
 */
export async function unpackArchive(input: {
  zip: ZipReader;
  archive: string;
  folder: string;
  /** The platform of the pinned build, never what the archive says. */
  platform: NodeJS.Platform;
  signal: AbortSignal;
  limits?: { entries: number; bytes: number };
}): Promise<void> {
  const { zip, archive, folder, signal } = input;
  const plan = planArchive(zip.list(archive), {
    links: input.platform === 'darwin',
    ...(input.limits ? { limits: input.limits } : {}),
  });
  const targets = new Map<string, string>();
  for (const { name, entry } of plan.links) targets.set(name, await text(zip.open(archive, entry)));
  resolveLinks(plan, targets);

  await mkdir(folder, { mode: 0o700 });
  for (const name of plan.folders)
    await mkdir(join(folder, name), { mode: 0o755, recursive: true });
  for (const { name, entry, executable } of plan.files) {
    const out = createWriteStream(join(folder, name), {
      flags: 'wx',
      mode: executable ? 0o755 : 0o644,
    });
    await pipeline(zip.open(archive, entry), out, { signal });
    if (out.bytesWritten !== entry.size) throw new UnsafeArchive('size');
  }
  const root = await realpath(folder);
  for (const [name, target] of targets) {
    const path = join(folder, name);
    if (!(await lstat(dirname(path))).isDirectory()) throw new UnsafeArchive('link');
    await symlink(target, path);
  }
  for (const name of targets.keys()) {
    const at = await realpath(join(folder, name));
    if (!at.startsWith(root + sep)) throw new UnsafeArchive('link');
  }
}

async function text(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk as Uint8Array);
    size += bytes.length;
    if (size > MAX_LINK_BYTES) throw new UnsafeArchive('link');
    chunks.push(bytes);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new UnsafeArchive('link');
  }
}
