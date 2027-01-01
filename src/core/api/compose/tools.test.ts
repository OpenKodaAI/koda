import { describe, expect, it } from 'vitest';
import { localShell } from './tools';

/** The `shell` tool's program per platform (L08 §5.10 "Shell behaviour"). */
describe('localShell', () => {
  const only =
    (...paths: string[]) =>
    (path: string) =>
      paths.includes(path);

  it('POSIX runs /bin/bash -c, or /bin/sh -c where bash is absent', () => {
    expect(localShell('linux', {}, only('/bin/bash'))).toEqual({
      shellPath: '/bin/bash',
      shellArgs: ['-c'],
    });
    expect(localShell('darwin', {}, only())).toEqual({ shellPath: '/bin/sh', shellArgs: ['-c'] });
  });

  it('Windows runs pwsh from PATH with -NoProfile -NonInteractive -Command', () => {
    const env = { PATH: 'C:\\Windows\\system32;C:\\Program Files\\PowerShell\\7' };
    expect(localShell('win32', env, only('C:\\Program Files\\PowerShell\\7\\pwsh.exe'))).toEqual({
      shellPath: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      shellArgs: ['-NoProfile', '-NonInteractive', '-Command'],
    });
  });

  it('Windows without PowerShell 7 falls back to Windows PowerShell, never /bin/sh', () => {
    const legacy = 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const shell = localShell('win32', { PATH: 'C:\\bin', SystemRoot: 'D:\\Win' }, only(legacy));
    expect(shell).toEqual({
      shellPath: legacy,
      shellArgs: ['-NoProfile', '-NonInteractive', '-Command'],
    });
    expect(localShell('win32', {}, only()).shellPath).toBe('powershell.exe');
  });
});
