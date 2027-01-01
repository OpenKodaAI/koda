import type { ZipEntry } from './zip-read';

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
/** L02 §5.10 archive limits. */
export const ARCHIVE_LIMITS = {
  maxEntries: 1_000_000,
  maxTotalBytes: 64 * GIB,
  freeReserveBytes: GIB,
  ratioCheckOverBytes: MIB,
  maxRatio: 100,
  maxNameBytes: 512,
} as const;

const S_IFMT = 0o170000;
const S_IFREG = 0o100000;
const S_IFDIR = 0o040000;

/** Windows device names, with or without an extension (`nul.txt` is the device too). */
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
/** Control characters and the characters Windows refuses in a name. */
// eslint-disable-next-line no-control-regex -- control characters are what this refuses
const BAD_CHAR = /[\u0000-\u001f<>"|?*]/;

/**
 * Why an entry name is refused (L02 §5.10), or `null`. Names are written on every platform, so a
 * name that Windows reads as another file (a stream after `:`, a trailing dot or space dropped, a
 * device) is refused everywhere (review M1 #12).
 */
export function badName(name: string): string | null {
  if (name.length === 0) return 'empty_name';
  if (Buffer.byteLength(name, 'utf8') > ARCHIVE_LIMITS.maxNameBytes) return 'name_too_long';
  if (name.includes('\\')) return 'backslash';
  if (name.includes('\0')) return 'nul';
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return 'absolute_path';
  if (name.normalize('NFC') !== name) return 'not_nfc';
  const parts = name.replace(/\/$/, '').split('/');
  if (parts.some((p) => p === '..' || p === '.' || p === '')) return 'traversal';
  if (name.includes(':')) return 'colon';
  if (BAD_CHAR.test(name)) return 'bad_char';
  if (parts.some((p) => p.endsWith('.') || p.endsWith(' '))) return 'trailing_dot_space';
  if (parts.some((p) => RESERVED.test(p))) return 'reserved_name';
  return null;
}

/** Regular files and directories only: a symlink, device, FIFO or socket entry is refused. */
export function badType(entry: ZipEntry): string | null {
  if (entry.unixMode === null || entry.unixMode === 0) return null;
  const type = entry.unixMode & S_IFMT;
  if (type === 0 || type === S_IFREG || type === S_IFDIR) return null;
  return 'special_file';
}

export function badRatio(entry: ZipEntry): string | null {
  if (entry.size <= ARCHIVE_LIMITS.ratioCheckOverBytes) return null;
  const compressed = Math.max(entry.compressedSize, 1);
  return entry.size / compressed > ARCHIVE_LIMITS.maxRatio ? 'compression_ratio' : null;
}

/** Every structural problem of the listing (first 10), without reading any entry. */
export function listingProblems(
  entries: readonly ZipEntry[],
  freeBytes: number | undefined,
): string[] {
  const problems: string[] = [];
  const add = (problem: string, name?: string) => {
    if (problems.length < 10) problems.push(name ? `${problem}:${name.slice(0, 200)}` : problem);
  };
  if (entries.length > ARCHIVE_LIMITS.maxEntries) add('too_many_entries');
  const limit = Math.min(
    freeBytes === undefined ? Infinity : freeBytes - ARCHIVE_LIMITS.freeReserveBytes,
    ARCHIVE_LIMITS.maxTotalBytes,
  );
  const total = entries.reduce((sum, e) => sum + e.size, 0);
  if (total > limit) add('too_large');
  const seen = new Set<string>();
  for (const entry of entries) {
    const problem = badName(entry.name) ?? badType(entry) ?? badRatio(entry);
    if (problem) add(problem, entry.name);
    if (seen.has(entry.name)) add('duplicate', entry.name);
    seen.add(entry.name);
  }
  return problems;
}
