import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KodaError } from '../../kernel';
import { streamsOf, type DeskStreams, type StartChild } from './child';
import type { UserScreen } from './display';

const DIGEST = /^[a-f0-9]{64}$/;

/**
 * The newest `koda-desk` that the desktop placed (L24b §2.6). Its folder has the name of its
 * SHA-256, and a file with other bytes is none. `uid`: null on Windows, where the folder is closed
 * to everybody else.
 */
export async function findDesk(
  bin: string,
  uid: number | null,
  name: 'koda-desk' | 'koda-desk.exe' = 'koda-desk',
): Promise<string | undefined> {
  const found: { file: string; digest: string; at: number }[] = [];
  for (const digest of await readdir(bin).catch(() => [])) {
    if (!DIGEST.test(digest)) continue;
    const file = join(bin, digest, name);
    const stat = await lstat(file).catch(() => undefined);
    if (stat?.isFile() && (uid === null || stat.uid === uid))
      found.push({ file, digest, at: stat.mtimeMs });
  }
  for (const { file, digest } of found.sort((a, b) => b.at - a.at)) {
    const bytes = await readFile(file).catch(() => undefined);
    if (bytes && createHash('sha256').update(bytes).digest('hex') === digest) return file;
  }
  return undefined;
}

/**
 * Starts `koda-desk` in the X11 session of the user of this host (L23 §5.11). It is a child with
 * pipes, so nobody else can speak to it and it lets go of every key when this Core ends (R5057).
 */
export function createHostDesk(deps: {
  /** `~/.koda/bin` */
  bin: string;
  uid: number;
  screen(): UserScreen | null;
  spawn: StartChild;
}): () => Promise<DeskStreams> {
  return async () => {
    const screen = deps.screen();
    const display = screen?.kind === 'x11' ? screen.display : null;
    const program = display === null ? undefined : await findDesk(deps.bin, deps.uid);
    if (display === null || program === undefined) throw new KodaError('computer.unsupported');
    // The way to a screen is in no environment that a program of an agent could get (R4499).
    const known = screen?.xAuthority ? [screen.xAuthority] : [];
    return streamsOf(await deps.spawn(program, ['stdio', display, ...known]));
  };
}
