import type { Stats } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { parseGitignore, type IgnoreMatcher } from '../workspace';
import { safeName } from './file-types';
import {
  forbidden,
  isMissing,
  readBytes,
  recheck,
  relativePath,
  skipName,
  withFile,
} from './paths';
import type { ArtifactDeps } from './ports';

const IGNORE_LIMIT = 1_048_576;

export function tree(deps: ArtifactDeps, root: string) {
  const rules = new Map<string, IgnoreMatcher>();
  async function matcher(dir: string) {
    const known = rules.get(dir);
    if (known) return known;
    const lines: string[] = [];
    for (const name of ['.gitignore', '.kodaignore']) {
      const path = join(dir, name);
      try {
        const text = await withFile(deps, root, path, async (file) => {
          if (file.stat.size > IGNORE_LIMIT) forbidden();
          const data = await readBytes(file, IGNORE_LIMIT);
          await recheck(deps, file);
          return data.toString('utf8');
        });
        lines.push(text);
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    const fresh = parseGitignore(lines.join('\n'));
    rules.set(dir, fresh);
    return fresh;
  }
  async function allowed(path: string, isDir = false) {
    const parts = relativePath(root, path).split('/');
    if (parts.some((part) => skipName(part) || !safeName(part))) return false;
    let parent = root;
    for (let i = 0; i < parts.length; i++) {
      const ignore = await matcher(parent);
      const last = parts.length - 1;
      for (let j = i; j <= last; j++) {
        if (ignore.ignored(parts.slice(i, j + 1).join('/'), isDir || j !== last)) return false;
      }
      parent = join(parent, parts[i] ?? '');
    }
    return true;
  }
  async function entries(path: string) {
    return deps.files.withDirectory(root, path, 'read', async (dir, check) => {
      if (dir.real !== path || !dir.stat.isDirectory()) forbidden();
      const names = await readdir(dir.ref, { withFileTypes: true });
      await check();
      return names;
    });
  }
  const exclude = (name: string, dir: string, excludeExternal: boolean) =>
    skipName(name) || (excludeExternal && dir === root && name.toLowerCase() === 'external');
  async function* walk(
    start: string = root,
    depth = 2,
    excludeExternal = false,
  ): AsyncGenerator<string> {
    const pending = [{ path: start, depth }];
    for (const current of pending) {
      for (const item of await entries(current.path)) {
        if (exclude(item.name, current.path, excludeExternal) || item.isSymbolicLink()) continue;
        const path = join(current.path, item.name);
        if (!(await allowed(path, item.isDirectory()))) continue;
        if (item.isDirectory() && current.depth > 0)
          pending.push({ path, depth: current.depth - 1 });
        else if (item.isFile()) yield path;
      }
    }
  }
  async function statOf(path: string): Promise<Stats | undefined> {
    if (!(await allowed(path))) return undefined;
    return deps.files
      .withDirectory(root, dirname(path), 'read', async (dir, check) => {
        if (dir.real !== dirname(path)) forbidden();
        const stat = await lstat(join(dir.ref, relative(dir.real, path)));
        await check();
        if (!stat.isFile() || stat.nlink !== 1 || deps.files.review(path, stat) === 'deny')
          return undefined;
        return stat;
      })
      .catch((error) => {
        if (isMissing(error)) return undefined;
        throw error;
      });
  }
  async function observed(explicit: readonly string[], moved?: string, start = root) {
    const current = new Map<string, Stats>();
    async function add(path: string) {
      const stat = await statOf(path);
      if (stat) current.set(path, stat);
    }
    // Match an explicit move before unrelated conversions consume its identity window.
    if (moved) await add(moved);
    const depth = start === root ? 2 : Math.max(0, 2 - relative(root, start).split(sep).length);
    for await (const path of walk(start, depth)) if (path !== moved) await add(path);
    for (const path of explicit) {
      if (relative(root, path).split(sep).length > 3) await add(path);
    }
    return current;
  }
  return { allowed, walk, observed, statOf };
}
