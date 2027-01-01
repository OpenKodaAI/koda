import { createHash } from 'node:crypto';
import { lstat, readdir, readlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileHash } from './review';
import { failed } from './package-pin';
import type { Preview } from './prepare';

export async function fingerprint(path: string) {
  const hash = createHash('sha256');
  let count = 0;
  async function visit(name: string): Promise<void> {
    if (++count > 100000) failed();
    const file = join(path, name);
    const stat = await lstat(file);
    hash.update(JSON.stringify([name, stat.mode]));
    if (stat.isFile()) hash.update(await fileHash(file));
    else if (stat.isSymbolicLink()) hash.update(JSON.stringify(await readlink(file)));
    else if (stat.isDirectory()) {
      for (const leaf of (await readdir(file)).sort()) await visit(join(name, leaf));
    } else failed();
  }
  if (!(await lstat(path)).isDirectory()) failed();
  await visit('');
  return hash.digest('hex');
}
export async function discard(p?: Preview) {
  if (p?.there) return p.there.remove();
  if (p) await rm(p.path, { recursive: true, force: true });
}
/** An installation on a host is looked at there. */
const lookAt = (p: Preview) => (p.there ? p.there.fingerprint() : fingerprint(p.path));
export function createInstallations() {
  const started = new WeakSet<Preview>();
  const items = new Map<string, { preview: Preview; hash: string }>();
  async function drop(id: string) {
    const entry = items.get(id);
    items.delete(id);
    await discard(entry?.preview);
  }
  async function remember(id: string, preview: Preview) {
    try {
      const hash = await lookAt(preview);
      await drop(id);
      items.set(id, { hash, preview });
    } catch (error) {
      await discard(preview);
      throw error;
    }
  }
  async function get(id: string, lockHash: string) {
    const entry = items.get(id);
    if (!entry) return;
    if (
      entry.preview.lockHash === lockHash &&
      (await lookAt(entry.preview).catch(() => null)) === entry.hash
    )
      return entry.preview;
    await drop(id);
  }
  return {
    firstStart(installation: Preview) {
      if (started.has(installation)) return false;
      started.add(installation);
      return true;
    },
    get,
    remember,
    drop,
    close: async () => {
      await Promise.all([...items.keys()].map(drop));
    },
  };
}
