import ssh2 from 'ssh2';
import type { ParsedKey } from 'ssh2';
import { join } from 'node:path';
import { readTextFile } from '../ssh-config';
import { LinkFailure } from './failure';

/** Reads private keys at the moment of a login and keeps none of them (L24b §5.2). */

const KEY_LIMIT = 64 * 1024;
/** The names that OpenSSH tries by itself. */
const DEFAULT_KEYS = ['id_rsa', 'id_ecdsa', 'id_ed25519'];

export const defaultKeyFiles = (home: string) =>
  DEFAULT_KEYS.map((name) => join(home, '.ssh', name));

type Read = { key: ParsedKey } | { problem: 'missing' | 'locked' | 'unusable' };

async function readKey(path: string, passphrase?: string): Promise<Read> {
  const text = await readTextFile(path, KEY_LIMIT).catch(() => undefined);
  if (text === undefined) return { problem: 'missing' };
  const parsed = ssh2.utils.parseKey(text, passphrase);
  const key = Array.isArray(parsed) ? parsed[0] : parsed;
  if (key && !(key instanceof Error)) return { key };
  // The library words it "Encrypted … no passphrase given" and "… bad passphrase?".
  const locked = key instanceof Error && /passphrase/i.test(key.message);
  return { problem: locked ? 'locked' : 'unusable' };
}

/** The one key of a host with the login `key`. Whatever is wrong with it is for a person. */
export async function requireKey(path: string, passphrase?: string): Promise<ParsedKey> {
  const read = await readKey(path, passphrase);
  if ('key' in read && read.key.isPrivateKey()) return read.key;
  if ('problem' in read && read.problem === 'locked')
    throw new LinkFailure('needs-user', 'host.secret_missing', { reason: 'secret' });
  throw new LinkFailure('auth-rejected', 'host.auth_failed', { detail: 'key file not usable' });
}

/** Keys that need nobody: those with a passphrase are left to the agent. */
export async function openKeys(paths: readonly string[]): Promise<ParsedKey[]> {
  const keys: ParsedKey[] = [];
  for (const path of paths) {
    const read = await readKey(path);
    if ('key' in read && read.key.isPrivateKey()) keys.push(read.key);
  }
  return keys;
}

/** The public half of each file, as an agent names its keys. `<file>.pub` serves a locked one. */
export async function publicHalves(paths: readonly string[]): Promise<Buffer[]> {
  const halves: Buffer[] = [];
  for (const path of paths) {
    const own = await readKey(path);
    const read = 'key' in own ? own : await readKey(`${path}.pub`);
    if ('key' in read) halves.push(read.key.getPublicSSH());
  }
  return halves;
}
