import type { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { cookieFor, displayAddress } from './authority';
import { openDisplay, type XConnection } from './connection';
import { createTypist, type Typist } from './typist';

/** The display this process was started for. */
export async function openLocalDisplay(
  env: Readonly<Record<string, string | undefined>>,
): Promise<XConnection> {
  const address = displayAddress(env['DISPLAY'] ?? '');
  if (!address) throw new Error('display');
  const file = env['XAUTHORITY'] ?? join(homedir(), '.Xauthority');
  const authority: Buffer | null = await readFile(file).catch(() => null);
  const cookie = authority && cookieFor(authority, address.number, hostname());
  return openDisplay(address, cookie);
}

export async function openTypist(
  env: NodeJS.ProcessEnv,
  wait: (ms: number) => Promise<void>,
): Promise<Typist> {
  return createTypist(await openLocalDisplay(env), { wait });
}
