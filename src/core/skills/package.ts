import type { ArchiveFile } from '../storage';
import { KodaError } from '../kernel';
import { parseSkill } from './format';
import { validatePaths } from './files';
import type { Context } from './records';

export function unpack(ctx: Context, folder: string, source: readonly ArchiveFile[]) {
  const docs = source.filter((f) => f.name === 'SKILL.md');
  const doc = docs[0];
  if (!doc || docs.length !== 1) throw new KodaError('import.invalid');
  const content = parseSkill(folder, doc.bytes);
  const files = source.filter((f) => f !== doc);
  validatePaths(
    ctx.archives.validateArchiveEntries,
    files.map((f) => ({ path: f.name, sizeBytes: f.bytes.byteLength })),
  );
  return { content, files };
}
