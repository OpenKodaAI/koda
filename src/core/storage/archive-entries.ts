import * as z from 'zod';
import { KodaError } from '../kernel';
import { badName } from './archive-check';
import type { ArchiveEntry, ArchiveLimits } from './agent-usage-ports';

const MB = 1024 * 1024;
export const AGENT_ARCHIVE_LIMITS = {
  maxFiles: 500,
  maxTotalBytes: 200 * MB,
  maxFileBytes: 50 * MB,
} as const;
export const SKILL_ARCHIVE_LIMITS = {
  maxFiles: 200,
  maxTotalBytes: 20 * MB,
  maxFileBytes: 5 * MB,
} as const;

const count = z.int().nonnegative();
const budget = z.object({ maxFiles: count, maxFileBytes: count, maxTotalBytes: count });
const schema = z.object({
  name: z.string(),
  type: z.enum(['file', 'directory']),
  size: count,
  compressedSize: count.optional(),
});

function checkEntry(input: ArchiveEntry, limits: ArchiveLimits) {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new KodaError('import.unsafe_path');
  const { name, size, compressedSize, type } = parsed.data;
  if (badName(name) || (type === 'file' && name.endsWith('/')))
    throw new KodaError('import.unsafe_path');
  if (type === 'directory' && size !== 0) throw new KodaError('import.invalid');
  if (size > limits.maxFileBytes || (compressedSize !== undefined && size > 100 * compressedSize))
    throw new KodaError('import.too_large');
  return parsed.data;
}

/** Validate the whole listing before a single file is materialized. Prefix collisions also
 * matter on case-insensitive hosts, including directories declared after their contents. */
export function validateArchiveEntries(
  entries: readonly ArchiveEntry[],
  limits: ArchiveLimits,
): void {
  if (!budget.safeParse(limits).success) throw new KodaError('import.invalid');
  if (entries.length > limits.maxFiles) throw new KodaError('import.too_large');
  const names = new Map<string, 'file' | 'directory'>();
  const parents = new Set<string>();
  let remaining = limits.maxTotalBytes;
  for (const input of entries) {
    const { name, size, type } = checkEntry(input, limits);
    remaining -= size;
    if (remaining < 0) throw new KodaError('import.too_large');
    const key = name.replace(/\/$/, '').toUpperCase().normalize('NFC');
    if (names.has(key) || (type === 'file' && parents.has(key)))
      throw new KodaError('import.invalid');
    for (let slash = key.indexOf('/'); slash !== -1; slash = key.indexOf('/', slash + 1)) {
      const parent = key.slice(0, slash);
      if (names.get(parent) === 'file') throw new KodaError('import.invalid');
      parents.add(parent);
    }
    names.set(key, type);
  }
}
