import {
  realpathSync,
  openSync,
  constants,
  closeSync,
  readSync,
  fstatSync,
  lstatSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import * as z from 'zod';
import { KodaError } from '../../kernel';
function pointer(file: string) {
  const invalid = () => new KodaError('code.path_denied');
  if (realpathSync.native(file) !== file) throw invalid();
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 8192 || stat.nlink !== 1) throw invalid();
    const bytes = Buffer.alloc(stat.size);
    if (readSync(fd, bytes) !== stat.size) throw invalid();
    return z
      .string()
      .regex(/^[^\r\n\0]+$/)
      .parse(new TextDecoder('utf8', { fatal: true }).decode(bytes).replace(/\r?\n$/, ''));
  } finally {
    closeSync(fd);
  }
}
/** Where Git keeps the head and the index of a linked worktree. Throws unless both sides agree. */
function adminDir(main: string, root: string): string | null {
  const link = join(root, '.git');
  const target = pointer(link);
  if (!target.startsWith('gitdir: ')) return null;
  const admin = resolve(root, target.slice(8));
  if (dirname(admin) !== join(main, '.git', 'worktrees')) return null;
  return resolve(admin, pointer(join(admin, 'gitdir'))) === link ? admin : null;
}

/** The directory with the head and the index of a worktree. */
export function gitDir(main: string, root: string): string | null {
  try {
    return main === root ? join(main, '.git') : adminDir(main, root);
  } catch {
    return null;
  }
}

/** A path in a restored database cannot by itself become a trusted execution directory. */
export function verifyLocal(
  main: string,
  root: string,
  { primary, git }: { primary: boolean; git: boolean },
) {
  try {
    if (!git) return primary && main === root && lstatSync(root).isDirectory();
    const common = join(main, '.git');
    if (!lstatSync(common).isDirectory() || realpathSync.native(common) !== common) return false;
    if (primary) return main === root;
    if (main === root) return false;
    return adminDir(main, root) !== null;
  } catch {
    return false;
  }
}
