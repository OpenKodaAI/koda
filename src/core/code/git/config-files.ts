import { constants } from 'node:fs';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { KodaError, isKodaError } from '../../kernel';
import type { ProjectGitDeps } from './process';

/** What the review of a repository looks at, on the computer that has the repository. */

export interface ConfigFiles {
  files: {
    lstat(path: string): Promise<{ kind: string; size: number; mode: number } | null>;
    realpath(path: string): Promise<string>;
    readNames(path: string): Promise<string[]>;
    readFile(path: string): Promise<Uint8Array>;
  };
}

const denied = () => new KodaError('code.path_denied');

const local: ConfigFiles['files'] = {
  async lstat(path) {
    const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw denied();
    });
    if (!stat) return null;
    const { size, mode } = stat;
    const kind = stat.isDirectory()
      ? 'dir'
      : stat.isFile()
        ? 'file'
        : stat.isSymbolicLink()
          ? 'symlink'
          : 'other';
    return { kind, size, mode };
  },
  realpath: (path) => realpath(path),
  readNames: (path) => readdir(path),
  readFile: (path) => readFile(path),
};

export function configFiles(d: ProjectGitDeps): ConfigFiles['files'] {
  if (d.hostId === undefined) return local;
  const { workspace } = d;
  /** Whatever the host refuses is refused here. A host that went away is not a refusal. */
  const asked = async <T>(answer: Promise<T>) => {
    try {
      return await answer;
    } catch (error) {
      if (isKodaError(error) && error.code.startsWith('host.') && error.code !== 'host.path_denied')
        throw error;
      throw denied();
    }
  };
  return {
    async lstat(path) {
      const stat = await asked(workspace.lstat(path));
      // The number that the Core of the host reads there, so that both agree on what was approved.
      return stat?.kind === 'file' ? { ...stat, mode: stat.mode | constants.S_IFREG } : stat;
    },
    realpath: (path) => asked(workspace.realpath(path)),
    readNames: (path) => asked(workspace.readNames(path)),
    readFile: (path) => asked(workspace.readFile(path)),
  };
}
