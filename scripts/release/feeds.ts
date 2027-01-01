/** One feed for each system, out of what each packing job wrote (L29 §5.5, AC 12). */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import * as z from 'zod';
import { fileNames } from '../../src/main/updates/names.ts';
import { systemOf, type PackageTarget } from './names.ts';

/** How many of a hundred installations get a version on its first day (L29 §4.2). */
export const FIRST_PERCENTAGE = 10;

const FeedSchema = z.object({
  version: z.string(),
  files: z.array(z.looseObject({ url: z.string(), sha512: z.string(), size: z.int() })).min(1),
  releaseDate: z.string(),
});
export type FeedParts = z.infer<typeof FeedSchema>;
export const readParts = (text: string): FeedParts =>
  FeedSchema.parse(parse(text, { maxAliasCount: 0 }));

/** `folder` has the files of the release, under the names of the feed. */
export function merge(
  folder: string,
  parts: readonly { target: PackageTarget; feed: FeedParts }[],
): string {
  const versions = [...new Set(parts.map(({ feed }) => feed.version))];
  const [version] = versions;
  if (version === undefined || versions.length > 1)
    throw new Error(`These feeds are of several versions: ${versions.join(', ')}`);
  const files = parts.flatMap(({ feed }) => feed.files);
  for (const { url, sha512, size } of files) {
    if (!existsSync(join(folder, url))) throw new Error(`The feed names ${url}, which is not here`);
    const data = readFileSync(join(folder, url));
    if (data.length !== size || createHash('sha512').update(data).digest('base64') !== sha512)
      throw new Error(`${url} is not the file of the feed`);
  }
  for (const { target } of parts) {
    const names = fileNames(systemOf(target), version, 'notify');
    if (!files.some(({ url }) => names.includes(url)))
      throw new Error(`The feed has no file for ${target}: ${names.join(', ')}`);
  }
  // The updater takes the first one when it cannot tell, and a Mac updates from the zip.
  const first = files.find(({ url }) => !url.endsWith('.dmg')) ?? files[0];
  const releaseDate = parts
    .map(({ feed }) => feed.releaseDate)
    .sort()
    .at(-1);
  return stringify({
    ...{ version, files, path: first?.url, sha512: first?.sha512 },
    ...{ stagingPercentage: FIRST_PERCENTAGE, releaseDate },
  });
}

/** The same feed for another part of the installations. */
export function staged(text: string, percentage: number): string {
  if (!Number.isInteger(percentage) || percentage < 0 || percentage > 100)
    throw new Error(`${percentage} is no percentage from 0 to 100`);
  const feed = z.record(z.string(), z.unknown()).parse(parse(text, { maxAliasCount: 0 }));
  return stringify({ ...feed, stagingPercentage: percentage });
}
