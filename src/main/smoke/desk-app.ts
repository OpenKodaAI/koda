import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const HEAD = /^(755|644) (\d{1,9}) ((?!.*\.\.)[A-Za-z0-9_][A-Za-z0-9._ /-]*)$/;

/**
 * `Koda Desk.app` is one file in the package and a folder on a Mac (L29 §5.2). The installer of the
 * Core has its own reader, so a mistake in one of them shows here.
 */
export function writeApp(packed: Buffer, folder: string): void {
  let at = 0;
  while (at < packed.length) {
    const end = packed.indexOf(10, at);
    const [, mode, size, path] =
      HEAD.exec(packed.subarray(at, Math.max(at, end)).toString('latin1')) ?? [];
    if (mode === undefined || size === undefined || path === undefined)
      throw new Error('the file is no app');
    at = end + 1 + Number(size);
    if (at > packed.length) throw new Error('the app is not whole');
    const file = join(folder, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, packed.subarray(end + 1, at), { flag: 'wx' });
    chmodSync(file, mode === '755' ? 0o755 : 0o644);
  }
}

/** Runs `use` with the app on the disk, and takes it away again. */
export async function withApp<T>(packed: Buffer, use: (app: string) => Promise<T>): Promise<T> {
  const folder = mkdtempSync(join(tmpdir(), 'koda-smoke-'));
  try {
    const app = join(folder, 'Koda Desk.app');
    writeApp(packed, app);
    return await use(app);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
