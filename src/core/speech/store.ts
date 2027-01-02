import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, lstat, mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { KodaError } from '../kernel';
import { speechUrl, type SpeechFile } from './model';
import type { PartDownload } from './ports';

/** One request. Small enough to end in time on a slow line, and to lose little when it breaks. */
const PART_BYTES = 8 * 1024 * 1024;

/** A folder of its own for each list of files, so a new model never mixes with an old one. */
export function speechFolder(cacheDir: string, files: readonly SpeechFile[]) {
  const revision = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  return join(cacheDir, 'speech-' + revision);
}
/** What arrived so far. It stays after a failure and after the end of Koda. */
const staging = (cacheDir: string, files: readonly SpeechFile[]) =>
  speechFolder(cacheDir, files) + '.part';

async function folder(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new KodaError('embedding.integrity');
}

/** The size of a plain file, and 0 when there is none. */
async function sizeAt(path: string) {
  const stat = await lstat(path).catch(() => undefined);
  return stat?.isFile() && stat.nlink === 1 ? stat.size : 0;
}

async function matches(path: string, file: SpeechFile) {
  if ((await sizeAt(path)) !== file.bytes) return false;
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex') === file.sha256;
}

/** Cheap, for the start of Koda. The worker reads every byte before it runs the model. */
export async function installed(cacheDir: string, files: readonly SpeechFile[]) {
  const root = speechFolder(cacheDir, files);
  for (const file of files) if ((await sizeAt(join(root, file.name))) !== file.bytes) return false;
  return true;
}

export async function verified(cacheDir: string, files: readonly SpeechFile[]) {
  const root = speechFolder(cacheDir, files);
  for (const file of files) if (!(await matches(join(root, file.name), file))) return false;
  return true;
}

export async function deleteModel(cacheDir: string, files: readonly SpeechFile[]) {
  for (const path of [speechFolder(cacheDir, files), staging(cacheDir, files)])
    await rm(path, { recursive: true, force: true });
}

export async function installModel(input: {
  cacheDir: string;
  files: readonly SpeechFile[];
  part: PartDownload;
  signal: AbortSignal;
  progress(received: number): void;
}) {
  const { cacheDir, files, part, signal, progress } = input;
  await folder(cacheDir);
  if (await installed(cacheDir, files)) return;
  const stage = staging(cacheDir, files);
  await folder(stage);
  let before = 0;
  for (const file of files) {
    const path = join(stage, file.name);
    await folder(dirname(path));
    let size = await sizeAt(path);
    if (size > file.bytes || size === 0) {
      await rm(path, { recursive: true, force: true });
      size = 0;
    }
    progress(before + size);
    while (size < file.bytes) {
      signal.throwIfAborted();
      const range = { from: size, to: Math.min(size + PART_BYTES, file.bytes) };
      const data = await part(speechUrl(file), range, signal);
      signal.throwIfAborted();
      if (data.byteLength !== range.to - range.from) throw new KodaError('embedding.integrity');
      await appendFile(path, data, { mode: 0o600 });
      size = range.to;
      progress(before + size);
    }
    if (!(await matches(path, file))) {
      // Nothing of it can be trusted, so the next try begins this file again.
      await rm(path, { force: true });
      throw new KodaError('embedding.integrity');
    }
    before += file.bytes;
  }
  signal.throwIfAborted();
  const target = speechFolder(cacheDir, files);
  await rm(target, { recursive: true, force: true });
  await rename(stage, target);
}
