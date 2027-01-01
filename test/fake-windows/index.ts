import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';

/**
 * The programs of a Windows host on this computer: PowerShell 7 for its scripts, and wine for the
 * helper of Koda. `KODA_HELPERS_RUNNER` is the program that runs a file of Windows, as in the tests
 * of the helpers.
 */

export const HELPER = resolve('out/helpers/win32-x64/koda-winsup.exe');
export const runner = process.env['KODA_HELPERS_RUNNER'] ?? 'false';

/** PowerShell is there, so the scripts can be tested. */
export const hasPowerShell =
  process.platform !== 'win32' &&
  (process.env['PATH'] ?? '').split(delimiter).some((folder) => existsSync(join(folder, 'pwsh')));
/** Wine and a built helper are there too. */
export const hasWine = hasPowerShell && runner !== 'false' && existsSync(HELPER);

/** The helper with its words, or PowerShell with the request that the host got. */
export function startProgram(
  words: string | undefined,
  command: string,
  options: { cwd: string; env: Record<string, string> },
): ChildProcessWithoutNullStreams {
  const [program, args] =
    words === undefined
      ? ['pwsh', command.split(' ').slice(1)]
      : [runner, [HELPER, ...words.split(' ')]];
  return spawn(program, args, { cwd: options.cwd, env: windowsEnv(options.env) });
}

/**
 * The variables of this process with others in place of them. Windows knows one variable for the
 * names that differ in case only, so a `https_proxy` of this computer gives way to `HTTPS_PROXY`.
 */
export function windowsEnv(env: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const given = new Set(Object.keys(env).map((name) => name.toUpperCase()));
  const rest = Object.entries(process.env).filter(([name]) => !given.has(name.toUpperCase()));
  return { ...Object.fromEntries(rest), ...env };
}
