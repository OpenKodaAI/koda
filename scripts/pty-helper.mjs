import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** Darwin's helper must be executable, including after ASAR extraction and before signing. */
export function preparePtyHelper(moduleRoot, arch) {
  const root = realpathSync(moduleRoot);
  const candidates = ['build/Release', 'build/Debug', `prebuilds/darwin-${arch}`];
  const native = candidates.find((dir) => existsSync(join(root, dir, 'pty.node')));
  if (!native) throw new Error('Missing Darwin PTY module for ' + arch);
  const helper = join(root, native, 'spawn-helper');
  const stat = lstatSync(helper);
  if (!stat.isFile() || !realpathSync(helper).startsWith(root + sep)) {
    throw new Error('Invalid Darwin PTY helper');
  }
  if ((stat.mode & 0o777) === 0o755) return;
  // pnpm can hard-link a dependency into several checkouts. Never chmod the shared inode.
  const staging = mkdtempSync(join(dirname(helper), '.koda-pty-'));
  const copy = join(staging, 'spawn-helper');
  try {
    copyFileSync(helper, copy);
    chmodSync(copy, 0o755);
    renameSync(copy, helper);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

if (process.platform === 'darwin' && process.argv[1] === fileURLToPath(import.meta.url)) {
  const require = createRequire(import.meta.url);
  preparePtyHelper(dirname(require.resolve('node-pty/package.json')), process.arch);
}
