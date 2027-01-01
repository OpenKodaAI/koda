/** The releases of the repository, through the program `gh`, which reads its token itself. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as z from 'zod';

export interface Release {
  tag: string;
  draft: boolean;
  prerelease: boolean;
  /** Names of the attached files. */
  files: string[];
}
export interface NewRelease {
  tag: string;
  title: string;
  notes: string;
  draft: boolean;
  prerelease: boolean;
  /** Paths. */
  files: readonly string[];
}
export interface Releases {
  list(): Release[];
  read(tag: string, name: string): Buffer;
  create(release: NewRelease): void;
  /** Puts the files there, in place of those with the same name. */
  replace(tag: string, files: Readonly<Record<string, string>>): void;
  /** Throws unless GitHub states that a workflow of this repository made the file. */
  attested(file: string, repository: string): void;
}

const Listed = z.array(
  z.object({
    ...{ tag_name: z.string(), draft: z.boolean(), prerelease: z.boolean() },
    assets: z.array(z.object({ name: z.string() })),
  }),
);
const MOST_BYTES = 2 ** 31 - 1;

export function gh(args: readonly string[], input?: string): Buffer {
  const { status, stdout, stderr, error } = spawnSync('gh', args, {
    ...(input === undefined ? {} : { input }),
    maxBuffer: MOST_BYTES,
  });
  if (error) throw new Error('The program gh is not installed');
  if (status !== 0)
    throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${stderr.toString().slice(0, 500)}`);
  return stdout;
}

/** A name that `gh` would read as an option, or as a path. */
const plain = (name: string): string => {
  if (!/^[A-Za-z0-9][\w.+-]*$/.test(name)) throw new Error(`${name} is no name of a file or a tag`);
  return name;
};

export function onGitHub(repository: string): Releases {
  const repo = ['--repo', repository];
  const withFolder = <T>(use: (folder: string) => T): T => {
    const folder = mkdtempSync(join(tmpdir(), 'koda-gh-'));
    try {
      return use(folder);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };
  return {
    list: () =>
      z
        .array(Listed)
        .parse(
          JSON.parse(
            gh([
              'api',
              '--paginate',
              '--slurp',
              `repos/${repository}/releases?per_page=100`,
            ]).toString(),
          ),
        )
        .flat()
        .map(({ tag_name: tag, draft, prerelease, assets }) => ({
          ...{ tag, draft, prerelease },
          files: assets.map(({ name }) => name),
        })),
    read: (tag, name) =>
      gh(['release', 'download', plain(tag), '--pattern', plain(name), '--output', '-', ...repo]),
    create: ({ tag, title, notes, draft, prerelease, files }) =>
      withFolder((folder) => {
        const text = join(folder, 'notes.md');
        writeFileSync(text, notes);
        const words = ['release', 'create', plain(tag), '--title', title, '--notes-file', text];
        if (draft) words.push('--draft', '--verify-tag');
        if (prerelease) words.push('--prerelease', '--latest=false');
        gh([...words, ...repo, ...files]);
      }),
    attested: (file, by) => void gh(['attestation', 'verify', file, '--repo', by]),
    replace: (tag, files) =>
      withFolder((folder) => {
        const paths = Object.entries(files).map(([name, text]) => {
          const path = join(folder, plain(name));
          writeFileSync(path, text);
          return path;
        });
        gh(['release', 'upload', plain(tag), '--clobber', ...repo, ...paths]);
      }),
  };
}
