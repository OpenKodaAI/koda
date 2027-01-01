import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { KodaError } from '../kernel';
import { MODEL_FILES, type AssetSet, type ModelDownload, type ModelFile } from './models';

function validate(file: ModelFile, data: Uint8Array) {
  if (data.length !== file.bytes || createHash('sha256').update(data).digest('hex') !== file.sha256)
    throw new KodaError('embedding.integrity');
}

async function directory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new KodaError('embedding.integrity');
}

export function assetPath(root: string, kind: AssetSet) {
  // Keep revisions isolated so an interrupted update cannot replace a working runtime.
  const revision = createHash('sha256').update(JSON.stringify(MODEL_FILES[kind])).digest('hex');
  return join(root, kind + '-' + revision);
}

export async function readAsset(root: string, file: ModelFile): Promise<Buffer> {
  const path = join(root, file.name);
  for (const folder of new Set([root, dirname(path)])) {
    const stat = await lstat(folder);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new KodaError('embedding.integrity');
  }
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || info.size !== file.bytes)
    throw new KodaError('embedding.integrity');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.ino !== info.ino ||
      stat.dev !== info.dev ||
      stat.size !== file.bytes
    )
      throw new KodaError('embedding.integrity');
    const data = Buffer.alloc(file.bytes);
    let offset = 0;
    while (offset < data.length) {
      const read = await handle.read(data, offset, data.length - offset, offset);
      if (!read.bytesRead) throw new KodaError('embedding.integrity');
      offset += read.bytesRead;
    }
    validate(file, data);
    return data;
  } finally {
    await handle.close();
  }
}

export async function cached(root: string, kind: AssetSet) {
  try {
    for (const file of MODEL_FILES[kind]) await readAsset(assetPath(root, kind), file);
    return true;
  } catch {
    return false;
  }
}

export async function installAssets(
  root: string,
  kind: AssetSet,
  download: ModelDownload,
  signal: AbortSignal,
  progress: (bytes: number) => void,
) {
  await directory(root);
  if (await cached(root, kind)) return;
  const dest = assetPath(root, kind);
  const stage = await mkdtemp(join(root, '.download-'));
  try {
    let bytes = 0;
    for (const file of MODEL_FILES[kind]) {
      signal.throwIfAborted();
      const data = await download(file.url, file.bytes, signal);
      signal.throwIfAborted();
      validate(file, data);
      const target = join(stage, file.name);
      await directory(dirname(target));
      await writeFile(target, data, { mode: 0o600, flag: 'wx' });
      progress((bytes += file.bytes));
    }
    signal.throwIfAborted();
    // Remove only our invalid cache for this exact immutable manifest, never a user's folder.
    await rm(dest, { force: true, recursive: true });
    await rename(stage, dest);
  } finally {
    await rm(stage, { force: true, recursive: true });
  }
}
