/** The draft on GitHub, which a person reads, edits and publishes (L29 §4.2). */
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Releases } from './github.ts';
import { channelOf } from './names.ts';

/** GitHub takes no file of 2 GiB and no more than a thousand of them. */
const MOST_BYTES = 2 ** 31 - 1;
const MOST_FILES = 1_000;

export function attachable(folder: string): string[] {
  const files = readdirSync(folder)
    .sort()
    .map((name) => join(folder, name));
  const large = files.filter((file) => statSync(file).size > MOST_BYTES);
  if (large.length > 0) throw new Error(`Too large for a release: ${large.join(', ')}`);
  if (files.length > MOST_FILES) throw new Error(`${files.length} files are too many`);
  return files;
}

export function draft(
  releases: Releases,
  { version, notes, files }: { version: string; notes: string; files: readonly string[] },
): void {
  const tag = `v${version}`;
  const there = releases.list().find((release) => release.tag === tag);
  if (there)
    throw new Error(
      there.draft ? `Delete the old draft of ${tag} first` : `${tag} is published already`,
    );
  releases.create({
    ...{ tag, title: `Koda ${version}`, notes, files },
    ...{ draft: true, prerelease: channelOf(version) === 'beta' },
  });
}
