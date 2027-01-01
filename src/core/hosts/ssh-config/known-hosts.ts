import { createHmac, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { readTextFile } from './files';
import { matchesPattern } from './lines';

/**
 * The keys that the user's own `ssh` already trusts (L24b §5.3 rule 3). A line is only ever read
 * here. `@cert-authority` counts for nothing, because Koda does not take host certificates.
 */

const FILE_LIMIT = 8 * 1024 * 1024;

export interface KnownKey {
  type: string;
  /** The key as the server sends it. */
  blob: Buffer;
  revoked: boolean;
  /** Where the user finds the line. `lookupKnownHosts` knows no file. */
  file?: string;
  line: number;
}

export interface KnownHosts {
  /** Keys of the lines that name the host, revoked ones included. */
  keys: readonly KnownKey[];
}

/** `|1|salt|hash`: HMAC-SHA1 over the name, so that the file does not show which hosts it names. */
function matchesHashed(entry: string, name: string): boolean {
  const [, version, salt, hash] = entry.split('|');
  if (version !== '1' || !salt || !hash) return false;
  const wanted = Buffer.from(hash, 'base64');
  const made = createHmac('sha1', Buffer.from(salt, 'base64')).update(name).digest();
  return wanted.length === made.length && timingSafeEqual(wanted, made);
}

function matchesNames(field: string, name: string): boolean {
  if (field.startsWith('|')) return matchesHashed(field, name);
  let found = false;
  for (const pattern of field.toLowerCase().split(',')) {
    if (pattern.startsWith('!')) {
      if (matchesPattern(name, pattern.slice(1))) return false;
    } else if (matchesPattern(name, pattern)) found = true;
  }
  return found;
}

/** The keys that `text` has for one host. The port stands in the name when it is not 22. */
export function lookupKnownHosts(
  text: string,
  host: { name: string; port: number; alias?: string },
): KnownKey[] {
  const plain = host.name.toLowerCase();
  const name =
    host.alias?.toLowerCase() ?? (host.port === 22 ? plain : `[${plain}]:${host.port.toString()}`);
  const keys: KnownKey[] = [];
  for (const [at, line] of text.split(/\r?\n/).entries()) {
    const fields = line.trim().split(/\s+/);
    if (!fields[0] || fields[0].startsWith('#')) continue;
    const marker = fields[0].startsWith('@') ? fields.shift()?.toLowerCase() : undefined;
    if (marker !== undefined && marker !== '@revoked') continue;
    const [names, type, data] = fields;
    if (!names || !type || !data || !matchesNames(names, name)) continue;
    const blob = Buffer.from(data, 'base64');
    if (blob.length > 0) keys.push({ type, blob, revoked: marker === '@revoked', line: at + 1 });
  }
  return keys;
}

/** The user's files, or those that `UserKnownHostsFile` names. A missing file knows nobody. */
export async function readKnownHosts(
  home: string,
  files: readonly string[] | undefined,
  host: { name: string; port: number; alias?: string },
): Promise<KnownHosts> {
  const paths = files ?? [join(home, '.ssh', 'known_hosts'), join(home, '.ssh', 'known_hosts2')];
  const keys: KnownKey[] = [];
  for (const path of paths) {
    // A file that cannot be read trusts nobody, and then the person is asked.
    const text = await readTextFile(path, FILE_LIMIT).catch(() => undefined);
    if (text) keys.push(...lookupKnownHosts(text, host).map((key) => ({ ...key, file: path })));
  }
  return { keys };
}
