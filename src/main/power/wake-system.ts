import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WakeSystem } from './wake';

const TIMEOUT_MS = 8_000;

/** `WakeSystem` over the real programs. */
export function realWakeSystem(): WakeSystem {
  const systemRoot = process.env['SystemRoot'] ?? 'C:\\Windows';
  return {
    platform: process.platform,
    systemRoot,
    run: (file, args) =>
      new Promise((resolve) => {
        execFile(
          file,
          [...args],
          { timeout: TIMEOUT_MS, windowsHide: true, env: { SystemRoot: systemRoot, LC_ALL: 'C' } },
          (error, stdout) => {
            resolve({ code: error ? 1 : 0, stdout });
          },
        );
      }),
    async withFile(text, use) {
      const folder = await mkdtemp(join(tmpdir(), 'koda-wake-'));
      try {
        const path = join(folder, 'wake.xml');
        // The scheduler reads UTF-16 with its byte order mark.
        await writeFile(path, Buffer.from(`\uFEFF${text}`, 'utf16le'), { mode: 0o600 });
        return await use(path);
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    },
  };
}
