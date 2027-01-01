import { statSync } from 'node:fs';
import { win32 } from 'node:path';

/**
 * Windows has no process group, so a child there starts through `koda-winsup own` (L01 §5.11, R4562).
 * It puts the child and all that it starts into a Job Object. The job ends with the process that was
 * started here, so `taskkill` reaches everything, and it ends with the Core, also after a crash.
 */

export interface JobLaunch {
  command: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
}

/**
 * Only these. Node refuses a batch file, because `cmd.exe` reads its arguments as commands, and
 * behind the helper nobody would.
 */
const PROGRAM = /\.(?:exe|com)$/i;
const programs = (name: string) => (PROGRAM.test(name) ? [name] : [name + '.com', name + '.exe']);

const isFile = (file: string) => statSync(file, { throwIfNoEntry: false })?.isFile() === true;

/**
 * The full path of the program, or undefined for one that is not there. A name without a folder is
 * looked up in the environment of the child, whose names have no case on Windows.
 */
export function windowsProgram(
  command: string,
  env: JobLaunch['env'],
  exists: (file: string) => boolean = isFile,
): string | undefined {
  if (/[\\/]/.test(command))
    return win32.isAbsolute(command) ? programs(command).find(exists) : undefined;
  const path = Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')?.[1] ?? '';
  return path
    .split(';')
    .map((folder) => folder.replace(/^"(.*)"$/, '$1'))
    .filter((folder) => win32.isAbsolute(folder))
    .flatMap((folder) => programs(win32.join(folder, command)))
    .find(exists);
}

/**
 * The same child behind the helper. `verbatim` says that the arguments are written as Windows wants
 * them, so the name of the program gets its quotes here and not from Node.
 */
export function inJob(
  helper: string,
  owner: number,
  launch: JobLaunch,
  verbatim: boolean,
  exists?: (file: string) => boolean,
): { command: string; args: string[]; argv0: string } | undefined {
  const file = windowsProgram(launch.command, launch.env, exists);
  if (file === undefined) return undefined;
  const program = verbatim ? `"${file}"` : file;
  // The helper lies in a folder that can have a blank, and with `verbatim` it would get no quotes.
  return {
    command: helper,
    argv0: 'koda-winsup',
    args: ['own', String(owner), program, ...launch.args],
  };
}
