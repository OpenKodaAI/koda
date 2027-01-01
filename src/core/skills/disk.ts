import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, relative } from 'node:path';
import { KodaError } from '../kernel';

export function unsafe(): never {
  throw new KodaError('import.unsafe_path');
}

export function exact(path: string) {
  if (!lstatSync(path).isDirectory() || relative(path, realpathSync.native(path)) !== '') unsafe();
}

/** Only descend through actual directories, one component at a time. */
export function child(root: string, segment: string) {
  exact(root);
  if (!segment || segment === '.' || segment === '..' || /[\\/]/.test(segment)) unsafe();
  const path = join(root, segment);
  if (!lstatSync(path, { throwIfNoEntry: false })) mkdirSync(path, { mode: 0o700 });
  exact(path);
  return path;
}

export function scratch(dataDir: string, name: 'imports' | 'exports', prefix: string) {
  const root = child(child(realpathSync.native(dataDir), 'tmp'), name);
  const dir = mkdtempSync(join(root, prefix));
  const original = lstatSync(dir);
  return {
    dir,
    check() {
      exact(dir);
      const current = lstatSync(dir);
      if (current.dev !== original.dev || current.ino !== original.ino) unsafe();
    },
    remove() {
      this.check();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
