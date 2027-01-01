import { execFileSync } from 'node:child_process';

/** Programs of the Windows runner of `ssh-windows`, started by its administrator. */
export const runs = (file: string, ...args: string[]): string =>
  execFileSync(file, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

export const powershell = (script: string): string =>
  runs('powershell.exe', '-NoProfile', '-NonInteractive', '-Command', script);
