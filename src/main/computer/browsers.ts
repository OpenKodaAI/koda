import { execFile } from 'node:child_process';
import { join } from 'node:path';
import type { BridgeParams } from '@koda/contracts/host-bridge';

/** The browsers of the Core, which main ends when the Core does not answer (L23 §5.7). */
export function createBrowserList(kill: (pid: number, pgid: number | null) => void) {
  const known = new Map<number, number | null>();
  return {
    report({ pid, pgid, running }: BridgeParams<'computer.browserProcess'>): void {
      if (running) known.set(pid, pgid);
      else known.delete(pid);
    },
    killAll(): void {
      for (const [pid, pgid] of known) kill(pid, pgid);
      known.clear();
    },
    forget: () => known.clear(),
  };
}

/** A browser leads its own group. Without one only the process itself is ended. */
export function killBrowser(pid: number, pgid: number | null): void {
  if (process.platform === 'win32') {
    const taskkill = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    execFile(taskkill, ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => undefined);
    return;
  }
  // 0 and 1 mean the group of Koda and every process.
  const target = pgid !== null && pgid > 1 ? -pgid : pid;
  if (target === 0 || target === 1) return;
  try {
    process.kill(target, 'SIGKILL');
  } catch {
    // Already gone.
  }
}
