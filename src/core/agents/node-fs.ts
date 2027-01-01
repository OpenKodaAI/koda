import {
  accessSync,
  constants,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { AgentFs } from './ports';

/**
 * The production `AgentFs` on `node:fs`. `homeDir` comes from the host's OS-user port; `platform`
 * (`process.platform` of the Core) decides whether paths compare case-folded.
 */
export function nodeAgentFs(homeDir: () => Promise<string>, platform: string): AgentFs {
  const resolve = (path: string): string => {
    const rest: string[] = [];
    let current = path;
    for (;;) {
      try {
        const real = realpathSync.native(current);
        return rest.length === 0 ? real : join(real, ...rest.reverse());
      } catch {
        const parent = dirname(current);
        if (parent === current) return path;
        rest.push(basename(current));
        current = parent;
      }
    }
  };
  const nearestExisting = (path: string): string => {
    let current = path;
    while (!exists(current)) {
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return current;
  };
  const exists = (path: string): boolean => {
    try {
      statSync(path);
      return true;
    } catch {
      return false;
    }
  };
  return {
    homeDir,
    caseInsensitive: platform === 'darwin' || platform === 'win32',
    resolve,
    exists,
    isEmptyDir(path) {
      try {
        return statSync(path).isDirectory() && readdirSync(path).length === 0;
      } catch {
        return false;
      }
    },
    accessible(path, access) {
      const dir = nearestExisting(path);
      try {
        if (!statSync(dir).isDirectory()) return false;
        if (access === 'read') {
          accessSync(dir, constants.R_OK);
          return true;
        }
        const probe = join(dir, `.koda-probe-${process.pid}`);
        writeFileSync(probe, '');
        rmSync(probe, { force: true });
        return true;
      } catch {
        return false;
      }
    },
    mkdirp(path) {
      mkdirSync(path, { recursive: true, mode: 0o700 });
    },
  };
}
